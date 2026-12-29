/**
 * Managed official Agent CLI installer and launcher selector.
 *
 * Twelve non-Claude Agent Providers (Antigravity `google-ai-plan`, Grok Build
 * and ten external Agents) can be installed into an isolated directory
 * `<DSH_HOME>/provider-agent-clients/<providerId>/` (versions/<slotId>/ plus an
 * atomically written active.json). Anthropic Claude ids are permanently rejected.
 *
 * This module never reads or writes credentials, never touches
 * `<DSH_HOME>/provider-agent-auth/`, and never modifies system-installed CLIs
 * or PATH. Every side effect is confined to the managed clients root.
 */
import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  chmodSync, closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync,
  readFileSync, readSync, realpathSync, renameSync, rmSync, statSync, writeFileSync, writeSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync, inflateRawSync } from 'node:zlib'

// ---------------------------------------------------------------------------
// Public constants
// ---------------------------------------------------------------------------

export const MANAGED_CLIENT_IDS = Object.freeze([
  'google-ai-plan',
  'grok-build',
  'github-copilot',
  'codebuddy',
  'kiro',
  'devin',
  'qoder',
  'auggie',
  'amp',
  'factory-droid',
  'junie',
  'muse-code',
])
export const EXTERNAL_CLIENT_ONLY_IDS = Object.freeze([])
export const CLIENT_PROVIDER_IDS = Object.freeze([...MANAGED_CLIENT_IDS, ...EXTERNAL_CLIENT_ONLY_IDS])
export const FORBIDDEN_CLIENT_PROVIDER_IDS = Object.freeze(['claude', 'claude-acp', 'claude-code', 'anthropic-claude'])
export const CLIENT_SOURCE_PREFERENCES = Object.freeze(['auto', 'managed', 'system'])
export const MAX_DOWNLOAD_BYTES = 512 * 1024 * 1024
export const DEFAULT_DOWNLOAD_TIMEOUT_MS = 180_000
export const MAX_REDIRECTS = 5
export const DEFAULT_PROBE_TIMEOUT_MS = 2_500
export const GROK_INSTALL_HOME_DIR = '.grok-install-home'
const MAX_ARCHIVE_EXTRACTED_BYTES = 1024 * 1024 * 1024
const MAX_ARCHIVE_ENTRIES = 20_000
const SYSTEM_VERSION_CACHE_TTL_MS = 300_000
export const MAX_SYSTEM_VERSION_CACHE = 128

/**
 * Host registry of the clients this module understands. `systemCommands` are
 * the public ACP executables looked up on PATH for conflict detection.
 */
export const AGENT_CLIENT_SPECS = Object.freeze({
  'grok-build': Object.freeze({
    id: 'grok-build', name: 'Grok Build', registryId: 'grok-build', distribution: 'npm', installKind: 'managed',
    binNames: Object.freeze(['grok']), systemCommands: Object.freeze(['grok']),
  }),
  'github-copilot': Object.freeze({
    id: 'github-copilot', name: 'GitHub Copilot', registryId: 'github-copilot-cli', distribution: 'npm', installKind: 'managed',
    binNames: Object.freeze(['copilot']), systemCommands: Object.freeze(['copilot']),
  }),
  codebuddy: Object.freeze({
    id: 'codebuddy', name: 'CodeBuddy / WorkBuddy Code', registryId: 'codebuddy-code', distribution: 'npm', installKind: 'managed',
    binNames: Object.freeze(['codebuddy', 'codebuddy-code', 'cbc']), systemCommands: Object.freeze(['codebuddy', 'codebuddy-code']),
  }),
  kiro: Object.freeze({
    id: 'kiro', name: 'Kiro CLI', registryId: 'kiro', distribution: 'binary', installKind: 'managed',
    binNames: Object.freeze(['kiro-cli', 'kiro']), systemCommands: Object.freeze(['kiro-cli', 'kiro']),
  }),
  devin: Object.freeze({
    id: 'devin', name: 'Devin CLI', registryId: 'devin', distribution: 'binary', installKind: 'managed',
    binNames: Object.freeze(['devin']), systemCommands: Object.freeze(['devin']),
  }),
  qoder: Object.freeze({
    id: 'qoder', name: 'Qoder CLI', registryId: 'qoder', distribution: 'npm', installKind: 'managed',
    binNames: Object.freeze(['qodercli', 'qoder']), systemCommands: Object.freeze(['qodercli', 'qoderclicn']),
  }),
  auggie: Object.freeze({
    id: 'auggie', name: 'Auggie CLI', registryId: 'auggie', distribution: 'npm', installKind: 'managed',
    binNames: Object.freeze(['auggie']), systemCommands: Object.freeze(['auggie']),
  }),
  amp: Object.freeze({
    id: 'amp', name: 'Amp', registryId: 'amp-acp', distribution: 'binary', installKind: 'managed',
    binNames: Object.freeze(['amp-acp', 'amp']), systemCommands: Object.freeze(['amp-acp']),
  }),
  'factory-droid': Object.freeze({
    id: 'factory-droid', name: 'Factory Droid', registryId: 'factory-droid', distribution: 'npm', installKind: 'managed',
    binNames: Object.freeze(['droid']), systemCommands: Object.freeze(['droid']),
  }),
  junie: Object.freeze({
    id: 'junie', name: 'JetBrains Junie', registryId: 'junie', distribution: 'binary', installKind: 'managed',
    binNames: Object.freeze(['junie']), systemCommands: Object.freeze(['junie']),
  }),
  'muse-code': Object.freeze({
    id: 'muse-code', name: 'Muse Code', registryId: 'muse-code', distribution: 'binary', installKind: 'managed',
    binNames: Object.freeze(['muse', 'muse-code']), systemCommands: Object.freeze(['muse', 'muse-code']),
  }),
  'google-ai-plan': Object.freeze({
    id: 'google-ai-plan', name: 'Antigravity', registryId: 'antigravity-acp', distribution: 'binary', installKind: 'managed',
    binNames: Object.freeze(['antigravity', 'agy']), systemCommands: Object.freeze(['agy']),
  }),
})

/** Structured error carrying the HTTP status, machine code and public details. */
export class AgentClientError extends Error {
  constructor(status, code, message, details = {}) {
    super(message)
    this.name = 'AgentClientError'
    this.status = status
    this.code = code
    this.details = details
  }
}

const fail = (status, code, message, details = {}) => new AgentClientError(status, code, message, details)

// ---------------------------------------------------------------------------
// Locked registry fallback (trimmed copy of dsh-acp-adapter registry entries;
// replaced verbatim by the build script when the adapter registry is present).
// ---------------------------------------------------------------------------

const LOCKED_AGENT_REGISTRY = {
  "antigravity-acp": {
    "version": "1.6.4",
    "distribution": {
      "binary": {
        "darwin-aarch64": {
          "archive": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.4-4620199824064512/darwin-arm/cli_mac_arm64.tar.gz",
          "cmd": "./antigravity",
          "args": [
            "acp"
          ],
          "sha512": "e250fdfbb7203499e66f1516668378a42695ce4500808cfc2bed571579c0f567d66fd7918c60782021685642cf4ac1ccb371f8785e5b3c69b6ea97b6b43c31e9"
        },
        "darwin-x86_64": {
          "archive": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.4-4620199824064512/darwin-x64/cli_mac_x64.tar.gz",
          "cmd": "./antigravity",
          "args": [
            "acp"
          ],
          "sha512": "722eef2cb110c311eda0ea161cc87234d87591f52c3af3c87f4f1c64071fd4cbcf273ac4f4670f06d2f17dfc2dfaa493c0eccf3b672d58e97453da4eddc68d3e"
        },
        "linux-x86_64": {
          "archive": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.4-4620199824064512/linux-x64/cli_linux_x64.tar.gz",
          "cmd": "./antigravity",
          "args": [
            "acp"
          ],
          "sha512": "ec5844c3130cd78b9ccdb10ec9bf6f6ec960933b4cc3efe7c23c6a80b4635591d2a4b3cc9d8e25c5afe0b60adddca3452cbea67112bade42f09240ad5e1d3272"
        },
        "linux-aarch64": {
          "archive": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.4-4620199824064512/linux-arm/cli_linux_arm64.tar.gz",
          "cmd": "./antigravity",
          "args": [
            "acp"
          ],
          "sha512": "4ccca64dd7eb8aafcc0513350f4d7f3b46c71c2a71751eca329a0c492b4c59fe627d9e741786dcba0fb02c70143747392eb1380573ce0629690868afee409265"
        },
        "windows-x86_64": {
          "archive": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.4-4620199824064512/windows-x64/cli_windows_x64.exe",
          "cmd": "./agy.exe",
          "args": [
            "acp"
          ],
          "sha512": "23a63ac81eac53b55b62f41638b684a38c80a961a875999e71a14279e6e338582264a270c1fa09871006522839c3af8dd1e22a980f14e6e6728c90fced14bb2c"
        },
        "windows-aarch64": {
          "archive": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.4-4620199824064512/windows-arm/cli_windows_arm64.exe",
          "cmd": "./agy.exe",
          "args": [
            "acp"
          ],
          "sha512": "341f64047dc01d631ff023af9f739989812cd476f9d5137e1e986a286154308f57fdf298b05fe659db6fb5d92cc0cde8ef722db683bce0fc1a2c5f8f05a6ab2d"
        }
      }
    }
  },
  "grok-build": {
    "version": "1.0.90",
    "distribution": {
      "npx": {
        "package": "@xai-official/grok@1.0.90",
        "args": [
          "agent",
          "stdio"
        ]
      }
    }
  },
  "github-copilot-cli": {
    "version": "1.0.114",
    "distribution": {
      "npx": {
        "package": "@github/copilot@1.0.114",
        "args": [
          "--acp"
        ]
      }
    }
  },
  "codebuddy-code": {
    "version": "2.185.0",
    "distribution": {
      "npx": {
        "package": "@tencent-ai/codebuddy-code@2.185.0",
        "args": [
          "--acp"
        ]
      }
    }
  },
  "kiro": {
    "version": "3.0.0",
    "distribution": {
      "binary": {
        "darwin-aarch64": {
          "archive": "https://prod.download.cli.kiro.dev/stable/3.0.0/kirocli-universal-darwin.tar.gz",
          "sha256": "fa32d8f2054d79642922db696683630114b2cea99a2c7f655becd923afe33ccf",
          "cmd": "./kirocli/bin/kiro-cli",
          "args": [
            "acp",
            "--agent-engine=v3"
          ]
        },
        "darwin-x86_64": {
          "archive": "https://prod.download.cli.kiro.dev/stable/3.0.0/kirocli-universal-darwin.tar.gz",
          "sha256": "fa32d8f2054d79642922db696683630114b2cea99a2c7f655becd923afe33ccf",
          "cmd": "./kirocli/bin/kiro-cli",
          "args": [
            "acp",
            "--agent-engine=v3"
          ]
        },
        "linux-aarch64": {
          "archive": "https://prod.download.cli.kiro.dev/stable/3.0.0/kirocli-aarch64-linux.tar.gz",
          "sha256": "ee719fcf8d1166a44eb543e9acada6e2766cf13765787612336d0a43f3903766",
          "cmd": "./kirocli/bin/kiro-cli",
          "args": [
            "acp",
            "--agent-engine=v3"
          ]
        },
        "linux-x86_64": {
          "archive": "https://prod.download.cli.kiro.dev/stable/3.0.0/kirocli-x86_64-linux.tar.gz",
          "sha256": "2ebb8688b84765e4baf46d6e28b3e79780e7724e198591c22d0528d03a88a282",
          "cmd": "./kirocli/bin/kiro-cli",
          "args": [
            "acp",
            "--agent-engine=v3"
          ]
        },
        "linux-aarch64-musl": {
          "archive": "https://prod.download.cli.kiro.dev/stable/3.0.0/kirocli-aarch64-linux-musl.zip",
          "sha256": "374cdf12c03ccd1c7d04a2e911a0f0b89277a3750c52b6cf10f44236fabb6fd9",
          "cmd": "./kirocli/bin/kiro-cli",
          "args": [
            "acp",
            "--agent-engine=v3"
          ]
        },
        "linux-x86_64-musl": {
          "archive": "https://prod.download.cli.kiro.dev/stable/3.0.0/kirocli-x86_64-linux-musl.zip",
          "sha256": "f11185c3edb2a9b80aa3b3f407e3fd6f003175c07ea9d83804d74f298d24eba3",
          "cmd": "./kirocli/bin/kiro-cli",
          "args": [
            "acp",
            "--agent-engine=v3"
          ]
        }
      }
    }
  },
  "devin": {
    "version": "3000.14.30821",
    "distribution": {
      "binary": {
        "darwin-aarch64": {
          "archive": "https://static.devin.ai/cli/3000.14.30821/devin-3000.14.30821-aarch64-apple-darwin.tar.gz",
          "cmd": "./bin/devin",
          "args": [
            "acp"
          ]
        },
        "darwin-x86_64": {
          "archive": "https://static.devin.ai/cli/3000.14.30821/devin-3000.14.30821-x86_64-apple-darwin.tar.gz",
          "cmd": "./bin/devin",
          "args": [
            "acp"
          ]
        },
        "linux-aarch64": {
          "archive": "https://static.devin.ai/cli/3000.14.30821/devin-3000.14.30821-aarch64-unknown-linux.tar.gz",
          "cmd": "./bin/devin",
          "args": [
            "acp"
          ]
        },
        "linux-x86_64": {
          "archive": "https://static.devin.ai/cli/3000.14.30821/devin-3000.14.30821-x86_64-unknown-linux.tar.gz",
          "cmd": "./bin/devin",
          "args": [
            "acp"
          ]
        },
        "windows-aarch64": {
          "archive": "https://static.devin.ai/cli/3000.14.30821/devin-3000.14.30821-aarch64-pc-windows.zip",
          "cmd": "./bin\\devin.exe",
          "args": [
            "acp"
          ]
        },
        "windows-x86_64": {
          "archive": "https://static.devin.ai/cli/3000.14.30821/devin-3000.14.30821-x86_64-pc-windows.zip",
          "cmd": "./bin\\devin.exe",
          "args": [
            "acp"
          ]
        }
      }
    }
  },
  "qoder": {
    "version": "1.1.92",
    "distribution": {
      "npx": {
        "package": "@qoder-ai/qodercli@1.1.92",
        "args": [
          "--acp"
        ]
      }
    }
  },
  "auggie": {
    "version": "0.37.0",
    "distribution": {
      "npx": {
        "package": "@augmentcode/auggie@0.37.0",
        "args": [
          "--acp"
        ],
        "env": {
          "AUGMENT_DISABLE_AUTO_UPDATE": "1"
        }
      }
    }
  },
  "amp-acp": {
    "version": "0.13.0",
    "distribution": {
      "binary": {
        "darwin-aarch64": {
          "archive": "https://github.com/tao12345666333/amp-acp/releases/download/v0.13.0/amp-acp-darwin-aarch64.tar.gz",
          "cmd": "./amp-acp",
          "sha256": "ca3315e3e54ea85c7e5db09d19a1908cd2ea149c8e83a728cefb814c7a490edf"
        },
        "darwin-x86_64": {
          "archive": "https://github.com/tao12345666333/amp-acp/releases/download/v0.13.0/amp-acp-darwin-x86_64.tar.gz",
          "cmd": "./amp-acp",
          "sha256": "75aeeb10a346276151fb38812a8aafd95d108765e794da0e1ff30b0aebfc6752"
        },
        "linux-aarch64": {
          "archive": "https://github.com/tao12345666333/amp-acp/releases/download/v0.13.0/amp-acp-linux-aarch64.tar.gz",
          "cmd": "./amp-acp",
          "sha256": "ad7e1c23ec29bf47f757d656fc4c9a957dd60533da034213a6bc7d33d1813d32"
        },
        "linux-x86_64": {
          "archive": "https://github.com/tao12345666333/amp-acp/releases/download/v0.13.0/amp-acp-linux-x86_64.tar.gz",
          "cmd": "./amp-acp",
          "sha256": "205c819383b6fd389b408120ebea9cdde5c2957530b5ce4ebc912998d4118f8b"
        },
        "windows-x86_64": {
          "archive": "https://github.com/tao12345666333/amp-acp/releases/download/v0.13.0/amp-acp-windows-x86_64.zip",
          "cmd": "amp-acp.exe",
          "sha256": "5bb7aad1f40f6a1c41a81dbb566bf550a00a627da41508b035cca8765a1422dd"
        }
      }
    }
  },
  "factory-droid": {
    "version": "1.14.0",
    "distribution": {
      "npx": {
        "package": "droid@1.14.0",
        "args": [
          "exec",
          "--output-format",
          "acp-daemon"
        ],
        "env": {
          "DROID_DISABLE_AUTO_UPDATE": "true",
          "FACTORY_DROID_AUTO_UPDATE_ENABLED": "false"
        }
      }
    }
  },
  "junie": {
    "version": "4100.5.0",
    "distribution": {
      "binary": {
        "darwin-aarch64": {
          "archive": "https://github.com/JetBrains/junie-acp-release/releases/download/4100.5/junie-release-4100.5-macos-aarch64.zip",
          "cmd": "./Applications/junie.app/Contents/MacOS/junie",
          "args": [
            "--acp=true"
          ]
        },
        "darwin-x86_64": {
          "archive": "https://github.com/JetBrains/junie-acp-release/releases/download/4100.5/junie-release-4100.5-macos-amd64.zip",
          "cmd": "./Applications/junie.app/Contents/MacOS/junie",
          "args": [
            "--acp=true"
          ]
        },
        "linux-aarch64": {
          "archive": "https://github.com/JetBrains/junie-acp-release/releases/download/4100.5/junie-release-4100.5-linux-aarch64.zip",
          "cmd": "./junie-app/bin/junie",
          "args": [
            "--acp=true"
          ]
        },
        "linux-x86_64": {
          "archive": "https://github.com/JetBrains/junie-acp-release/releases/download/4100.5/junie-release-4100.5-linux-amd64.zip",
          "cmd": "./junie-app/bin/junie",
          "args": [
            "--acp=true"
          ]
        },
        "windows-x86_64": {
          "archive": "https://github.com/JetBrains/junie-acp-release/releases/download/4100.5/junie-release-4100.5-windows-amd64.zip",
          "cmd": "./junie/junie.exe",
          "args": [
            "--acp=true"
          ]
        },
        "windows-aarch64": {
          "archive": "https://github.com/JetBrains/junie-acp-release/releases/download/4100.5/junie-release-4100.5-windows-aarch64.zip",
          "cmd": "./junie/junie.exe",
          "args": [
            "--acp=true"
          ]
        }
      }
    }
  },
  "muse-code": {
    "version": "1.4.14",
    "distribution": {
      "binary": {
        "darwin-aarch64": {
          "archive": "https://lookaside.facebook.com/lookaside/muse/download/?channel=muse&version=1.4.14-R7309.1&file=muse-aarch64-macos",
          "sha256": "1c96114408acbeade9a8fb79e3b4425e5b64d50425938568aef01bdc04ce2e03",
          "cmd": "./muse",
          "args": [
            "acp"
          ],
          "env": {
            "MUSE_EXPERIMENTAL_ACP": "on"
          }
        },
        "darwin-x86_64": {
          "archive": "https://lookaside.facebook.com/lookaside/muse/download/?channel=muse&version=1.4.14-R7309.1&file=muse-x86-macos",
          "sha256": "6da5a12d3298afba45afec929fc385b516084ed28e9504ae29354dbcdfc4089d",
          "cmd": "./muse",
          "args": [
            "acp"
          ],
          "env": {
            "MUSE_EXPERIMENTAL_ACP": "on"
          }
        },
        "linux-aarch64": {
          "archive": "https://lookaside.facebook.com/lookaside/muse/download/?channel=muse&version=1.4.14-R7309.1&file=muse-aarch64-linux",
          "sha256": "3dc39b8fa26f9963cc2038f2966c0932ed5a39f0f9efb39cc0266a261cbbcf76",
          "cmd": "./muse",
          "args": [
            "acp"
          ],
          "env": {
            "MUSE_EXPERIMENTAL_ACP": "on"
          }
        },
        "linux-x86_64": {
          "archive": "https://lookaside.facebook.com/lookaside/muse/download/?channel=muse&version=1.4.14-R7309.1&file=muse-x86-linux",
          "sha256": "0809aac7cb58d18f5022b6d05e02aa1974683c0ec430e5f04d25b60ed17de2da",
          "cmd": "./muse",
          "args": [
            "acp"
          ],
          "env": {
            "MUSE_EXPERIMENTAL_ACP": "on"
          }
        },
        "windows-aarch64": {
          "archive": "https://lookaside.facebook.com/lookaside/muse/download/?channel=muse&version=1.4.14-R7309.1&file=muse-aarch64-windows.exe",
          "sha256": "64cef76cb210de993d31478ee582ef4639bbb212df8912b74f45d40431e66e82",
          "cmd": "./muse.exe",
          "args": [
            "acp"
          ],
          "env": {
            "MUSE_EXPERIMENTAL_ACP": "on"
          }
        },
        "windows-x86_64": {
          "archive": "https://lookaside.facebook.com/lookaside/muse/download/?channel=muse&version=1.4.14-R7309.1&file=muse-x86-windows.exe",
          "sha256": "20d18c426cc26e9e4b3cc07008ec07ec97e12e466a2be8cd2797b2e0e2018382",
          "cmd": "./muse.exe",
          "args": [
            "acp"
          ],
          "env": {
            "MUSE_EXPERIMENTAL_ACP": "on"
          }
        }
      }
    }
  }
}

const ADAPTER_REGISTRY_URLS = Object.freeze([
  './node_modules/@sirnple/dsh-acp-adapter/assets/registry/registry.json',
  '../dsh-acp-adapter/assets/registry/registry.json',
])
const OFFICIAL_REDIRECT_HOSTS = Object.freeze({
  'github.com': Object.freeze([
    'release-assets.githubusercontent.com',
    'objects.githubusercontent.com',
    'github-releases.githubusercontent.com',
  ]),
  'www.github.com': Object.freeze([
    'release-assets.githubusercontent.com',
    'objects.githubusercontent.com',
    'github-releases.githubusercontent.com',
  ]),
})

// ---------------------------------------------------------------------------
// Small path / fs helpers
// ---------------------------------------------------------------------------

function isPathInside(parentDir, candidate) {
  const parent = resolve(parentDir)
  const child = resolve(candidate)
  if (parent === child) return false
  const rel = relative(parent, child)
  return rel.length > 0 && !rel.startsWith('..') && !isAbsolute(rel)
}

function isPathInsideOrSame(parentDir, candidate) {
  const parent = resolve(parentDir)
  const child = resolve(candidate)
  if (parent === child) return true
  const rel = relative(parent, child)
  return rel.length > 0 && !rel.startsWith('..') && !isAbsolute(rel)
}

function normalizePreference(value) {
  return value === 'managed' || value === 'system' ? value : 'auto'
}

function delay(ms) {
  return new Promise((resolvePromise) => { setTimeout(resolvePromise, ms) })
}

function atomicWriteJson(file, value) {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  renameSync(tmp, file)
}

function readFileHeadSync(file, length = 512) {
  let fd
  try {
    fd = openSync(file, 'r')
    const buffer = Buffer.alloc(length)
    const read = readSync(fd, buffer, 0, length, 0)
    return buffer.subarray(0, read)
  } catch {
    return Buffer.alloc(0)
  } finally {
    if (fd !== undefined) { try { closeSync(fd) } catch {} }
  }
}

function isRegularFile(filePath) {
  try {
    return statSync(filePath).isFile()
  } catch {
    return false
  }
}

/** Public path helpers. */
export function clientsRoot(env = process.env) {
  return join(env?.DSH_HOME || join(homedir(), '.dsh'), 'provider-agent-clients')
}

export function clientDir(providerId, env = process.env) {
  return join(clientsRoot(env), String(providerId))
}

export function clientStatePath(env = process.env) {
  return join(clientsRoot(env), 'state.json')
}

/**
 * Locate an executable on PATH or standard user bin folders without invoking a
 * shell. Mirrors external-agents.js `findExecutableOnHost` so system conflict
 * detection sees the same installation the Provider Hub launcher sees.
 */
export function findExecutableOnHost(names, env = process.env, platform = process.platform) {
  const list = Array.isArray(names) ? names : [names]
  const pathDirs = String(env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean)
  const extraDirs = platform === 'win32'
    ? [
      ...(env.LOCALAPPDATA ? [join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links')] : []),
      ...(env.APPDATA ? [join(env.APPDATA, 'npm')] : []),
      join(homedir(), '.local', 'bin'),
    ]
    : [
      join(homedir(), '.local', 'bin'),
      '/opt/homebrew/bin',
      '/usr/local/bin',
    ]
  const dirs = [...new Set([...pathDirs, ...extraDirs].filter(Boolean))]
  const exts = platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : ['']
  for (const name of list) {
    if (typeof name !== 'string' || name.length === 0) continue
    if (isAbsolute(name) && isRegularFile(name)) return name
    for (const dir of dirs) {
      for (const ext of exts) {
        const candidate = name.endsWith(ext) ? join(dir, name) : join(dir, `${name}${ext}`)
        if (isRegularFile(candidate)) return candidate
      }
    }
  }
  return undefined
}

// ---------------------------------------------------------------------------
// Registry + catalog
// ---------------------------------------------------------------------------

export function platformKeyFor(platform = process.platform, arch = process.arch) {
  const os = platform === 'win32' ? 'windows' : platform === 'darwin' ? 'darwin' : platform === 'linux' ? 'linux' : ''
  const cpu = arch === 'x64' ? 'x86_64' : arch === 'arm64' ? 'aarch64' : ''
  if (!os || !cpu) return ''
  return `${os}-${cpu}`
}

function normalizeRegistryAgents(value) {
  if (Array.isArray(value)) return value.filter((entry) => entry && typeof entry === 'object')
  if (value && typeof value === 'object') {
    return Object.entries(value).map(([id, entry]) => ({ ...(entry && typeof entry === 'object' ? entry : {}), id }))
  }
  return []
}

/** Load the adapter's bundled registry, an injected copy, or the locked fallback. */
export function loadAdapterRegistry({ registryAgents } = {}) {
  if (registryAgents !== undefined) return { agents: normalizeRegistryAgents(registryAgents), source: 'injected', path: '' }
  for (const relativeUrl of ADAPTER_REGISTRY_URLS) {
    try {
      const file = fileURLToPath(new URL(relativeUrl, import.meta.url))
      const parsed = JSON.parse(readFileSync(file, 'utf8'))
      if (Array.isArray(parsed?.agents)) return { agents: parsed.agents, source: 'adapter', path: file }
    } catch {}
  }
  return { agents: [], source: 'bundled', path: '' }
}

function lockEntryFor(registry, spec) {
  const upstream = registry.agents.find((entry) => entry?.id === spec.registryId) ?? registry.agents.find((entry) => entry?.id === spec.id)
  if (upstream !== undefined) return { entry: upstream, source: registry.source }
  const locked = LOCKED_AGENT_REGISTRY[spec.registryId] ?? LOCKED_AGENT_REGISTRY[spec.id]
  if (locked !== undefined) return { entry: locked, source: 'bundled' }
  return { entry: undefined, source: registry.source }
}

function parseNpmPackageName(npxPackage) {
  const text = String(npxPackage ?? '').trim()
  if (text.length === 0) return ''
  let name = text
  if (text.startsWith('@')) {
    const slash = text.indexOf('/')
    if (slash === -1) return ''
    const at = text.indexOf('@', slash)
    if (at !== -1) name = text.slice(0, at)
  } else {
    const at = text.indexOf('@')
    if (at !== -1) name = text.slice(0, at)
  }
  return /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i.test(name) ? name : ''
}

/** Resolve the locked version and official distribution for every known provider. */
export function resolveClientCatalog(options = {}) {
  const { platform = process.platform, arch = process.arch, registryAgents } = options
  const platformKey = platformKeyFor(platform, arch)
  const registry = loadAdapterRegistry({ registryAgents })
  return CLIENT_PROVIDER_IDS.map((id) => buildCatalogEntry(AGENT_CLIENT_SPECS[id], registry, platformKey))
}

function buildCatalogEntry(spec, registry, platformKey) {
  const base = {
    id: spec.id,
    name: spec.name,
    installKind: spec.installKind,
    registryId: spec.registryId,
    distribution: spec.distribution,
    platformKey,
    platformSupported: false,
    unsupportedReason: '',
    lockedVersion: '',
    registrySource: 'bundled',
    integrityMode: '',
    archiveKind: '',
    npm: null,
    binary: null,
  }
  if (spec.installKind === 'external') {
    return { ...base, platformSupported: true, registrySource: 'external', integrityMode: 'external' }
  }
  const { entry, source } = lockEntryFor(registry, spec)
  base.registrySource = source
  if (entry === undefined) {
    return { ...base, unsupportedReason: `未找到 ${spec.name}（${spec.registryId}）的官方注册表条目，无法确定锁定版本。` }
  }
  const lockedVersion = typeof entry.version === 'string' ? entry.version.trim() : ''
  base.lockedVersion = lockedVersion
  if (!platformKey) {
    return { ...base, unsupportedReason: `当前平台 ${String(registry.platform ?? '')}${platformKey === '' ? '' : ` (${platformKey})`} 不受支持，无法托管安装 ${spec.name}。` }
  }
  if (spec.distribution === 'npm') {
    const npx = entry.distribution?.npx
    const packageName = parseNpmPackageName(npx?.package)
    if (packageName.length === 0 || lockedVersion.length === 0) {
      return { ...base, unsupportedReason: `${spec.name} 的官方注册表缺少有效的 npm 分发包或锁定版本。` }
    }
    return {
      ...base,
      platformSupported: true,
      integrityMode: 'npm',
      npm: {
        packageName,
        version: lockedVersion,
        registrySpec: typeof npx.package === 'string' ? npx.package : `${packageName}@${lockedVersion}`,
        args: Array.isArray(npx.args) ? [...npx.args] : [],
        env: npx.env && typeof npx.env === 'object' ? { ...npx.env } : {},
      },
    }
  }
  const binaryMap = entry.distribution?.binary
  const record = binaryMap && typeof binaryMap === 'object' ? binaryMap[platformKey] : undefined
  if (record === undefined || record === null || typeof record.archive !== 'string' || record.archive.length === 0) {
    const available = binaryMap && typeof binaryMap === 'object' ? Object.keys(binaryMap) : []
    const fallbackSha512 = typeof record?.sha512 === 'string' ? record.sha512.trim().toLowerCase() : ''
    const fallbackSha256 = typeof record?.sha256 === 'string' ? record.sha256.trim().toLowerCase() : ''
    return {
      ...base,
      unsupportedReason: `当前平台 ${platformKey} 没有 ${spec.name} 的官方分发包（注册表仅提供 ${available.join(' / ') || '无'}），无法安装；请改用系统安装或其他支持该平台的 Agent。`,
      integrityMode: fallbackSha512.length > 0 ? 'sha512' : fallbackSha256.length > 0 ? 'sha256' : 'https-only',
    }
  }
  const archiveKind = detectArchiveKind(record.archive)
  const sha256 = typeof record.sha256 === 'string' ? record.sha256.trim().toLowerCase() : ''
  const sha512 = typeof record.sha512 === 'string' ? record.sha512.trim().toLowerCase() : ''
  return {
    ...base,
    platformSupported: true,
    integrityMode: sha512.length > 0 ? 'sha512' : sha256.length > 0 ? 'sha256' : 'https-only',
    archiveKind,
    binary: {
      archiveUrl: record.archive,
      archiveKind,
      sha256,
      sha512,
      cmd: typeof record.cmd === 'string' ? record.cmd : '',
      args: Array.isArray(record.args) ? [...record.args] : [],
      env: record.env && typeof record.env === 'object' ? { ...record.env } : {},
    },
  }
}

export function detectArchiveKind(archiveUrl) {
  let pathname
  try { pathname = new URL(String(archiveUrl)).pathname.toLowerCase() } catch { pathname = String(archiveUrl).toLowerCase().split('?')[0] }
  if (pathname.endsWith('.zip')) return 'zip'
  if (pathname.endsWith('.tar.gz') || pathname.endsWith('.tgz')) return 'tar.gz'
  return 'single'
}

// ---------------------------------------------------------------------------
// Persistent state
// ---------------------------------------------------------------------------

export function defaultClientState() {
  return { version: 1, providers: {} }
}

function normalizeStateEntry(entry) {
  return {
    sourcePreference: normalizePreference(entry?.sourcePreference),
    pendingCleanup: entry?.pendingCleanup === true,
    pendingCleanupSlots: Array.isArray(entry?.pendingCleanupSlots)
      ? entry.pendingCleanupSlots.filter((slot) => typeof slot === 'string' && /^[A-Za-z0-9._-]+$/.test(slot) && slot !== '.' && slot !== '..')
      : [],
  }
}

export function loadClientState(env = process.env) {
  try {
    const raw = JSON.parse(readFileSync(clientStatePath(env), 'utf8'))
    if (raw === null || typeof raw !== 'object' || raw.version !== 1 || raw.providers === null || typeof raw.providers !== 'object' || Array.isArray(raw.providers)) {
      return defaultClientState()
    }
    const providers = {}
    for (const [id, entry] of Object.entries(raw.providers)) {
      if (!AGENT_CLIENT_SPECS[id] || entry === null || typeof entry !== 'object') continue
      providers[id] = normalizeStateEntry(entry)
    }
    return { version: 1, providers }
  } catch {
    return defaultClientState()
  }
}

export function saveClientState(state, env = process.env) {
  atomicWriteJson(clientStatePath(env), state)
}

function withProviderState(state, providerId, entry) {
  return { ...state, providers: { ...state.providers, [providerId]: normalizeStateEntry(entry) } }
}

/** Resolve how the launcher should prefer managed vs system vs npm-installed clients. */
export function getClientSourcePreference(providerId, options = {}) {
  const { env = process.env } = options
  const id = typeof providerId === 'string' ? providerId.trim().toLowerCase() : ''
  if (!AGENT_CLIENT_SPECS[id]) return 'auto'
  return normalizePreference(loadClientState(env).providers[id]?.sourcePreference)
}

// ---------------------------------------------------------------------------
// Archive validation + pure Node extraction (zip / tar.gz)
// ---------------------------------------------------------------------------

/**
 * Validate and normalize one archive entry path. Rejects absolute paths, drive
 * prefixes, UNC paths, NUL bytes, `..` segments and Windows ADS colons. An
 * empty result means the entry is the archive root ("./").
 */
export function normalizeArchiveEntryName(name) {
  if (typeof name !== 'string' || name.length === 0) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', '归档包含空条目名。')
  if (name.includes('\0')) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', `归档条目名包含 NUL 字节：${JSON.stringify(name)}`)
  let raw = name.replace(/\\/g, '/')
  if (raw.startsWith('/')) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', `归档条目使用绝对路径：${name}`)
  if (/^[A-Za-z]:/.test(raw)) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', `归档条目包含驱动器前缀：${name}`)
  const segments = []
  for (const part of raw.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', `归档条目包含路径穿越（..）：${name}`)
    if (part.includes(':')) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', `归档条目包含非法冒号：${name}`)
    segments.push(part)
  }
  return segments.join('/')
}

export function validateArchiveEntryNames(names) {
  if (!Array.isArray(names)) throw fail(400, 'INVALID_ARCHIVE', '归档条目列表无效。')
  return names.map((name) => normalizeArchiveEntryName(typeof name === 'string' ? name : name?.name))
}

function resolveWithin(baseDir, relativeName) {
  const normalized = normalizeArchiveEntryName(relativeName)
  if (normalized.length === 0) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', `归档条目指向根目录：${relativeName}`)
  const base = resolve(baseDir)
  const target = resolve(base, normalized)
  if (!isPathInside(base, target)) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', `归档条目逃逸出目标目录：${relativeName}`)
  return target
}

const ZIP_EOCD_SIGNATURE = 0x06054b50
const ZIP64_EOCD_SIGNATURE = 0x06064b50
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50
const ZIP_CENTRAL_SIGNATURE = 0x02014b50
const ZIP_LOCAL_SIGNATURE = 0x04034b50

/**
 * Parse and validate every ZIP central-directory entry, decompressing all
 * member data in memory. Nothing is written to disk here.
 */
export function parseZipArchiveEntries(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer)
  if (buf.length < 22) throw fail(400, 'INVALID_ARCHIVE', 'ZIP 归档过短或已损坏。')
  let eocd = -1
  const minPos = Math.max(0, buf.length - 22 - 0xffff)
  for (let i = buf.length - 22; i >= minPos; i -= 1) {
    if (buf.readUInt32LE(i) === ZIP_EOCD_SIGNATURE) { eocd = i; break }
  }
  if (eocd < 0) throw fail(400, 'INVALID_ARCHIVE', 'ZIP 归档缺少中央目录结束记录（EOCD）。')
  let total = buf.readUInt16LE(eocd + 10)
  let cdSize = buf.readUInt32LE(eocd + 12)
  let cdOffset = buf.readUInt32LE(eocd + 16)
  if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    // ZIP64: locate the ZIP64 EOCD record through the locator right before EOCD.
    const locator = eocd - 20
    if (locator < 0 || buf.readUInt32LE(locator) !== ZIP64_LOCATOR_SIGNATURE) throw fail(400, 'INVALID_ARCHIVE', 'ZIP64 归档缺少有效的 EOCD 定位器。')
    const zip64Eocd = Number(buf.readBigUInt64LE(locator + 8))
    if (zip64Eocd + 56 > buf.length || buf.readUInt32LE(zip64Eocd) !== ZIP64_EOCD_SIGNATURE) throw fail(400, 'INVALID_ARCHIVE', 'ZIP64 EOCD 记录损坏。')
    total = Number(buf.readBigUInt64LE(zip64Eocd + 32))
    cdSize = Number(buf.readBigUInt64LE(zip64Eocd + 40))
    cdOffset = Number(buf.readBigUInt64LE(zip64Eocd + 48))
  }
  if (total > MAX_ARCHIVE_ENTRIES) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', `ZIP 归档条目数 ${total} 超过上限 ${MAX_ARCHIVE_ENTRIES}。`)
  if (!Number.isSafeInteger(cdOffset) || !Number.isSafeInteger(cdSize) || cdOffset < 0 || cdSize < 0 || cdOffset + cdSize > buf.length) throw fail(400, 'INVALID_ARCHIVE', 'ZIP 中央目录越界。')
  const entries = []
  let totalUncompressed = 0
  let pointer = cdOffset
  for (let index = 0; index < total; index += 1) {
    if (pointer + 46 > buf.length || buf.readUInt32LE(pointer) !== ZIP_CENTRAL_SIGNATURE) throw fail(400, 'INVALID_ARCHIVE', 'ZIP 中央目录条目损坏。')
    const flags = buf.readUInt16LE(pointer + 8)
    const method = buf.readUInt16LE(pointer + 10)
    let compressedSize = buf.readUInt32LE(pointer + 20)
    let uncompressedSize = buf.readUInt32LE(pointer + 24)
    const nameLen = buf.readUInt16LE(pointer + 28)
    const extraLen = buf.readUInt16LE(pointer + 30)
    const commentLen = buf.readUInt16LE(pointer + 32)
    const externalAttrs = buf.readUInt32LE(pointer + 38)
    let localOffset = buf.readUInt32LE(pointer + 42)
    const rawName = buf.subarray(pointer + 46, pointer + 46 + nameLen).toString('utf8')
    // Sizes and offsets always come from the Central Directory. When any of
    // them is saturated (ZIP64), read the real 64-bit values from extra field
    // 0x0001 in the documented order.
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff || buf.readUInt16LE(pointer + 34) === 0xffff) {
      const extraStart = pointer + 46 + nameLen
      const extraEnd = extraStart + extraLen
      let cursor = extraStart
      let zip64Found = false
      while (cursor + 4 <= extraEnd) {
        const headerId = buf.readUInt16LE(cursor)
        const dataSize = buf.readUInt16LE(cursor + 2)
        const dataStart = cursor + 4
        if (dataStart + dataSize > extraEnd) break
        if (headerId === 0x0001) {
          let field = dataStart
          const readField = () => {
            if (field + 8 > dataStart + dataSize) throw fail(400, 'INVALID_ARCHIVE', `ZIP64 扩展字段不完整：${rawName}`)
            const value = Number(buf.readBigUInt64LE(field))
            field += 8
            return value
          }
          if (uncompressedSize === 0xffffffff) uncompressedSize = readField()
          if (compressedSize === 0xffffffff) compressedSize = readField()
          if (localOffset === 0xffffffff) localOffset = readField()
          zip64Found = true
          break
        }
        cursor = dataStart + dataSize
      }
      if (!zip64Found) throw fail(400, 'INVALID_ARCHIVE', `ZIP64 条目缺少 0x0001 扩展字段：${rawName}`)
    }
    pointer += 46 + nameLen + extraLen + commentLen
    const normalized = normalizeArchiveEntryName(rawName)
    if ((flags & 0x0001) !== 0) throw fail(400, 'UNSUPPORTED_ARCHIVE', `不支持加密的 ZIP 条目：${rawName}`)
    const unixMode = (externalAttrs >>> 16) & 0xffff
    const fileType = unixMode & 0o170000
    if (fileType === 0o120000) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', `归档条目 "${rawName}" 是符号链接，拒绝解压。`)
    if (!Number.isSafeInteger(compressedSize) || !Number.isSafeInteger(uncompressedSize) || !Number.isSafeInteger(localOffset) || localOffset < 0) throw fail(400, 'INVALID_ARCHIVE', `ZIP 条目大小无效：${rawName}`)
    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== ZIP_LOCAL_SIGNATURE) throw fail(400, 'INVALID_ARCHIVE', `ZIP 本地文件头损坏：${rawName}`)
    const localNameLen = buf.readUInt16LE(localOffset + 26)
    const localExtraLen = buf.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + localNameLen + localExtraLen
    if (dataStart + compressedSize > buf.length) throw fail(400, 'INVALID_ARCHIVE', `ZIP 条目数据越界：${rawName}`)
    totalUncompressed += uncompressedSize
    if (totalUncompressed > MAX_ARCHIVE_EXTRACTED_BYTES) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', 'ZIP 归档解压后体积超过上限。')
    const isDirectory = rawName.endsWith('/') || rawName.endsWith('\\') || fileType === 0o040000
    if (isDirectory || normalized.length === 0) {
      entries.push({ name: normalized, rawName, type: 'dir', mode: unixMode & 0o777, data: Buffer.alloc(0) })
      continue
    }
    const compressed = buf.subarray(dataStart, dataStart + compressedSize)
    let data
    if (method === 0) data = Buffer.from(compressed)
    else if (method === 8) {
      try { data = inflateRawSync(compressed) } catch (error) { throw fail(400, 'INVALID_ARCHIVE', `ZIP 条目解压失败 ${rawName}：${error.message}`) }
    } else throw fail(400, 'UNSUPPORTED_ARCHIVE', `不支持的 ZIP 压缩方法 ${method}：${rawName}`)
    if (data.length !== uncompressedSize) throw fail(400, 'INVALID_ARCHIVE', `ZIP 条目大小与目录声明不一致：${rawName}`)
    entries.push({ name: normalized, rawName, type: 'file', mode: unixMode & 0o777, data })
  }
  return entries
}

function tarString(buf, start, length) {
  let end = start
  const limit = Math.min(buf.length, start + length)
  while (end < limit && buf[end] !== 0) end += 1
  return buf.subarray(start, end).toString('utf8')
}

function parseTarNumber(block) {
  if ((block[0] & 0x80) !== 0) {
    let value = block[0] & 0x7f
    for (let i = 1; i < block.length; i += 1) value = value * 256 + block[i]
    return value
  }
  const text = block.toString('ascii').replace(/\0.*$/s, '').trim()
  if (text.length === 0) return 0
  const parsed = Number.parseInt(text, 8)
  if (!Number.isFinite(parsed) || parsed < 0) throw fail(400, 'INVALID_ARCHIVE', 'tar 头部包含无效的八进制数值。')
  return parsed
}

function parsePaxRecords(data) {
  const records = {}
  const text = Buffer.isBuffer(data) ? data : Buffer.from(data)
  let offset = 0
  while (offset < text.length) {
    const space = text.indexOf(0x20, offset)
    if (space === -1) break
    const length = Number.parseInt(text.subarray(offset, space).toString('ascii'), 10)
    if (!Number.isFinite(length) || length <= 0 || offset + length > text.length) break
    let record = text.subarray(space + 1, offset + length).toString('utf8')
    if (record.endsWith('\n')) record = record.slice(0, -1)
    const eq = record.indexOf('=')
    if (eq > 0) records[record.slice(0, eq)] = record.slice(eq + 1)
    offset += length
  }
  return records
}

/**
 * Parse and validate every tar.gz member (ustar, pax and GNU long names).
 * Links, devices and FIFOs are rejected before any extraction happens.
 */
export function parseTarGzArchiveEntries(buffer) {
  let tar
  try { tar = gunzipSync(Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer)) } catch (error) { throw fail(400, 'INVALID_ARCHIVE', `tar.gz 解压失败：${error.message}`) }
  const entries = []
  let offset = 0
  let paxPath
  let nextLongName
  let paxGlobal = {}
  let totalBytes = 0
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every((byte) => byte === 0)) break
    const nameField = tarString(header, 0, 100)
    const mode = parseTarNumber(header.subarray(100, 108))
    const size = parseTarNumber(header.subarray(124, 136))
    const typeByte = header[156]
    const typeflag = typeByte === 0 ? '0' : String.fromCharCode(typeByte)
    const prefix = tarString(header, 345, 155)
    const dataStart = offset + 512
    if (size < 0 || dataStart + size > tar.length) throw fail(400, 'INVALID_ARCHIVE', 'tar 条目数据越界。')
    const data = tar.subarray(dataStart, dataStart + size)
    offset = dataStart + Math.ceil(size / 512) * 512
    if (typeflag === 'L') { nextLongName = data.toString('utf8').replace(/\0+$/s, ''); continue }
    if (typeflag === 'K') { continue }
    if (typeflag === 'x' || typeflag === 'X') {
      const pax = parsePaxRecords(data)
      if (typeof pax.path === 'string') paxPath = pax.path
      if (typeof pax.linkpath === 'string') { nextLongName = undefined }
      continue
    }
    if (typeflag === 'g') { paxGlobal = { ...paxGlobal, ...parsePaxRecords(data) }; continue }
    let fullName = nameField
    if (prefix.length > 0) fullName = `${prefix.replace(/\/+$/u, '')}/${nameField}`
    if (nextLongName !== undefined) { fullName = nextLongName; nextLongName = undefined }
    if (paxPath !== undefined) { fullName = paxPath; paxPath = undefined }
    else if (typeof paxGlobal.path === 'string' && fullName.length === 0) fullName = paxGlobal.path
    if (fullName.length === 0) throw fail(400, 'INVALID_ARCHIVE', 'tar 条目缺少名称。')
    if (typeflag === '2' || typeflag === '1') throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', `归档条目 "${fullName}" 是${typeflag === '2' ? '符号链接' : '硬链接'}，拒绝解压。`)
    const normalized = normalizeArchiveEntryName(fullName)
    if (typeflag === '5' || normalized.length === 0) {
      entries.push({ name: normalized, rawName: fullName, type: 'dir', mode: mode & 0o777, data: Buffer.alloc(0) })
      continue
    }
    if (typeflag !== '0' && typeflag !== '7') throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', `归档条目 "${fullName}" 的类型 "${typeflag}" 不受支持（仅允许常规文件与目录）。`)
    totalBytes += size
    if (totalBytes > MAX_ARCHIVE_EXTRACTED_BYTES) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', 'tar.gz 解压后总体积超过上限。')
    if (entries.length >= MAX_ARCHIVE_ENTRIES) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', `归档条目数超过上限 ${MAX_ARCHIVE_ENTRIES}。`)
    entries.push({ name: normalized, rawName: fullName, type: 'file', mode: mode & 0o777, data })
  }
  return entries
}

/**
 * Validate all archive entries and only then write regular files/directories
 * inside destinationDir. Default extractor for managed binary installs.
 */
export function extractArchiveSafely({ archivePath, destinationDir, kind } = {}) {
  if (kind !== 'zip' && kind !== 'tar.gz') throw fail(400, 'UNSUPPORTED_ARCHIVE', `不支持的归档类型：${String(kind)}`)
  if (typeof archivePath !== 'string' || typeof destinationDir !== 'string') throw fail(400, 'INVALID_ARCHIVE', '缺少归档路径或目标目录。')
  const buffer = readFileSync(archivePath)
  const entries = kind === 'zip' ? parseZipArchiveEntries(buffer) : parseTarGzArchiveEntries(buffer)
  const base = resolve(destinationDir)
  mkdirSync(base, { recursive: true })
  const extracted = []
  for (const entry of entries) {
    if (!entry.name) continue
    const target = resolveWithin(base, entry.name)
    if (entry.type === 'dir') { mkdirSync(target, { recursive: true }); continue }
    mkdirSync(dirname(target), { recursive: true })
    const requestedMode = typeof entry.mode === 'number' && entry.mode > 0 ? (entry.mode & 0o777) : 0o644
    writeFileSync(target, entry.data, { mode: requestedMode | 0o600 })
    if ((requestedMode & 0o111) !== 0) { try { chmodSync(target, requestedMode | 0o600) } catch {} }
    extracted.push(entry.name)
  }
  return { extracted, count: entries.length }
}

// ---------------------------------------------------------------------------
// Download with manual HTTPS redirects, timeout, size cap and SHA-256
// ---------------------------------------------------------------------------

function readHeader(headers, name) {
  if (headers === undefined || headers === null) return ''
  if (typeof headers.get === 'function') {
    const value = headers.get(name)
    return value === null || value === undefined ? '' : String(value)
  }
  const wanted = String(name).toLowerCase()
  if (typeof headers === 'object') {
    for (const [key, value] of Object.entries(headers)) {
      if (key.toLowerCase() === wanted && value !== undefined && value !== null) return String(Array.isArray(value) ? value[0] : value)
    }
  }
  return ''
}

export function allowedDownloadHosts(archiveUrl) {
  try {
    const host = new URL(String(archiveUrl)).hostname.toLowerCase()
    const hosts = new Set([host])
    for (const extra of OFFICIAL_REDIRECT_HOSTS[host] ?? []) hosts.add(extra)
    return [...hosts]
  } catch {
    return []
  }
}

/**
 * Enforce the production download policy: https: only and only hosts declared
 * by the registry entry (plus documented GitHub release redirect hosts).
 * `allowTestHttp` is a test-only escape hatch that still rejects non-HTTP(S).
 */
export function validateDownloadUrl(url, { allowTestHttp = false, allowedHosts = [] } = {}) {
  let parsed
  try { parsed = new URL(String(url)) } catch { throw fail(400, 'UNSAFE_DOWNLOAD_URL', `下载地址无效：${String(url)}`) }
  const protocol = parsed.protocol.toLowerCase()
  const host = parsed.hostname.toLowerCase()
  if (allowTestHttp) {
    if (protocol !== 'http:' && protocol !== 'https:') throw fail(400, 'UNSAFE_DOWNLOAD_URL', `测试模式仅允许 http:/https: 下载地址，收到：${protocol}`)
    return parsed.toString()
  }
  if (protocol !== 'https:') throw fail(400, 'UNSAFE_DOWNLOAD_URL', `下载地址必须使用 https:，收到：${protocol}//${host}`)
  if (parsed.username.length > 0 || parsed.password.length > 0) throw fail(400, 'UNSAFE_DOWNLOAD_URL', '下载地址不允许携带凭据。')
  const list = Array.isArray(allowedHosts) ? allowedHosts.map((item) => String(item).toLowerCase()) : []
  if (!list.includes(host)) throw fail(400, 'UNSAFE_DOWNLOAD_URL', `下载主机 ${host} 不在官方分发源白名单内（${list.join(', ') || '空'}）。`)
  return parsed.toString()
}

function raceWithAbort(promise, signal, abortError) {
  if (signal.aborted) return Promise.reject(abortError())
  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false
    const onAbort = () => { if (settled) return; settled = true; rejectPromise(abortError()) }
    signal.addEventListener('abort', onAbort, { once: true })
    Promise.resolve(promise).then((value) => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      resolvePromise(value)
    }, (error) => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      rejectPromise(error)
    })
  })
}

async function consumeResponseBody(response, writeChunk, signal, abortError) {
  const body = response?.body
  if (body === undefined || body === null) {
    if (typeof response?.arrayBuffer === 'function') { writeChunk(new Uint8Array(await response.arrayBuffer())); return }
    if (typeof response?.text === 'function') { writeChunk(Buffer.from(await response.text(), 'utf8')); return }
    return
  }
  if (typeof body.getReader === 'function') {
    const reader = body.getReader()
    const onAbort = () => { try { reader.cancel().catch(() => {}) } catch {} }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      for (;;) {
        if (signal.aborted) throw abortError()
        const { done, value } = await raceWithAbort(reader.read(), signal, abortError)
        if (done) break
        if (value !== undefined) writeChunk(value)
      }
    } finally {
      signal.removeEventListener('abort', onAbort)
      try { reader.releaseLock?.() } catch {}
    }
    return
  }
  if (typeof body[Symbol.asyncIterator] === 'function') {
    const iterator = body[Symbol.asyncIterator]()
    const onAbort = () => { try { iterator.return?.() } catch {} }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      for (;;) {
        if (signal.aborted) throw abortError()
        const { done, value } = await raceWithAbort(iterator.next(), signal, abortError)
        if (done) break
        if (value !== undefined) writeChunk(value)
      }
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
    return
  }
  if (typeof body.on === 'function') {
    await new Promise((resolvePromise, rejectPromise) => {
      let settled = false
      const failOnce = (error) => { if (settled) return; settled = true; signal.removeEventListener('abort', onAbort); rejectPromise(error) }
      const onAbort = () => { try { body.destroy?.() } catch {}; failOnce(abortError()) }
      signal.addEventListener('abort', onAbort, { once: true })
      body.on('data', (chunk) => {
        if (settled) return
        if (signal.aborted) { failOnce(abortError()); return }
        try { writeChunk(chunk) } catch (error) { failOnce(error) }
      })
      body.on('end', () => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', onAbort)
        resolvePromise()
      })
      body.on('error', (error) => failOnce(error))
      if (signal.aborted) onAbort()
    })
    return
  }
  if (typeof body.arrayBuffer === 'function') { writeChunk(new Uint8Array(await body.arrayBuffer())); return }
  if (body instanceof Uint8Array) { writeChunk(body); return }
  throw fail(502, 'DOWNLOAD_FAILED', '无法读取下载响应流。')
}

/**
 * Download one official file to destPath. Follows at most `maxRedirects`
 * redirects manually, re-validating every hop, streams into a SHA-256 hash,
 * enforces a hard timeout / byte cap and removes the partial file on failure.
 */
export async function downloadOfficialFile({
  url, destPath, allowedHosts = [], fetchImpl = globalThis.fetch, allowTestHttp = false,
  maxBytes = MAX_DOWNLOAD_BYTES, timeoutMs = DEFAULT_DOWNLOAD_TIMEOUT_MS, maxRedirects = MAX_REDIRECTS,
  signal, onProgress, headers,
} = {}) {
  if (typeof fetchImpl !== 'function') throw fail(500, 'FETCH_UNAVAILABLE', '当前运行环境没有可用的 fetch 实现，无法下载官方客户端。')
  let currentUrl = validateDownloadUrl(url, { allowTestHttp, allowedHosts })
  const controller = new AbortController()
  const externalAbort = () => controller.abort()
  if (signal) {
    if (signal.aborted) controller.abort()
    else signal.addEventListener('abort', externalAbort, { once: true })
  }
  let timedOut = false
  const timer = setTimeout(() => { timedOut = true; controller.abort() }, Math.max(1, Number(timeoutMs) || DEFAULT_DOWNLOAD_TIMEOUT_MS))
  const abortError = () => (timedOut
    ? fail(504, 'DOWNLOAD_TIMEOUT', `下载超时（${timeoutMs} ms）：${currentUrl}`)
    : fail(499, 'CANCELLED', '任务已取消'))
  let fd
  try {
    let response
    for (let hop = 0; ; hop += 1) {
      if (controller.signal.aborted) throw abortError()
      let pending
      try {
        pending = fetchImpl(currentUrl, {
          redirect: 'manual',
          signal: controller.signal,
          headers: { 'user-agent': 'dsh-provider-hub-agent-clients/0.4.2', ...(headers ?? {}) },
        })
      } catch (error) {
        if (controller.signal.aborted) throw abortError()
        throw fail(502, 'DOWNLOAD_FAILED', `下载失败：${String(error?.message ?? error).slice(0, 300)}`)
      }
      try {
        response = await raceWithAbort(Promise.resolve(pending), controller.signal, abortError)
      } catch (error) {
        if (error instanceof AgentClientError) throw error
        if (controller.signal.aborted) throw abortError()
        throw fail(502, 'DOWNLOAD_FAILED', `下载失败：${String(error?.message ?? error).slice(0, 300)}`)
      }
      const status = Number(response?.status ?? 0)
      if (status === 301 || status === 302 || status === 303 || status === 307 || status === 308) {
        const location = readHeader(response?.headers, 'location')
        if (location.length === 0) throw fail(502, 'BAD_REDIRECT', `HTTP ${status} 重定向缺少 Location：${currentUrl}`)
        if (hop >= maxRedirects) throw fail(502, 'TOO_MANY_REDIRECTS', `下载重定向次数超过上限 ${maxRedirects}：${currentUrl}`)
        let next
        try { next = new URL(location, currentUrl).toString() } catch { throw fail(502, 'BAD_REDIRECT', `重定向地址无效：${location}`) }
        currentUrl = validateDownloadUrl(next, { allowTestHttp, allowedHosts })
        continue
      }
      break
    }
    const status = Number(response?.status ?? 0)
    if (status < 200 || status >= 300) throw fail(502, 'DOWNLOAD_HTTP_ERROR', `下载失败：HTTP ${status} ${currentUrl}`)
    const contentLength = Number(readHeader(response?.headers, 'content-length'))
    const declaredTotal = Number.isFinite(contentLength) && contentLength > 0 ? contentLength : 0
    if (declaredTotal > maxBytes) throw fail(413, 'DOWNLOAD_TOO_LARGE', `下载体积 ${declaredTotal} 字节超过上限 ${maxBytes} 字节：${currentUrl}`)
    const hash = createHash('sha256')
    const hash512 = createHash('sha512')
    let bytes = 0
    if (typeof destPath === 'string' && destPath.length > 0) {
      mkdirSync(dirname(destPath), { recursive: true })
      fd = openSync(destPath, 'w')
    }
    const writeChunk = (chunk) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      bytes += buffer.length
      if (bytes > maxBytes) throw fail(413, 'DOWNLOAD_TOO_LARGE', `下载体积超过上限 ${maxBytes} 字节：${currentUrl}`)
      hash.update(buffer)
      hash512.update(buffer)
      if (fd !== undefined) writeSync(fd, buffer)
      if (typeof onProgress === 'function') {
        onProgress({
          bytesDownloaded: bytes,
          totalBytes: declaredTotal,
          percent: declaredTotal > 0 ? Math.min(100, Math.round((bytes / declaredTotal) * 10000) / 100) : 0,
        })
      }
    }
    try {
      await consumeResponseBody(response, writeChunk, controller.signal, abortError)
    } catch (error) {
      if (error instanceof AgentClientError) throw error
      if (controller.signal.aborted) throw abortError()
      throw fail(502, 'DOWNLOAD_FAILED', `读取下载数据失败：${String(error?.message ?? error).slice(0, 300)}`)
    }
    if (fd !== undefined) { closeSync(fd); fd = undefined }
    if (typeof onProgress === 'function') {
      onProgress({ bytesDownloaded: bytes, totalBytes: declaredTotal > 0 ? declaredTotal : bytes, percent: 100 })
    }
    return { sha256: hash.digest('hex'), sha512: hash512.digest('hex'), bytes, totalBytes: declaredTotal > 0 ? declaredTotal : bytes, finalUrl: currentUrl }
  } catch (error) {
    if (fd !== undefined) { try { closeSync(fd) } catch {} }
    if (typeof destPath === 'string' && destPath.length > 0) { try { rmSync(destPath, { force: true }) } catch {} }
    if (error instanceof AgentClientError) throw error
    if (controller.signal.aborted) throw abortError()
    throw fail(502, 'DOWNLOAD_FAILED', `下载失败：${String(error?.message ?? error).slice(0, 300)}`)
  } finally {
    clearTimeout(timer)
    if (signal) signal.removeEventListener('abort', externalAbort)
  }
}

// ---------------------------------------------------------------------------
// npm invocation (isolated prefix) and install inspection
// ---------------------------------------------------------------------------

/** Prefer running npm-cli.js through the current Node binary to avoid cmd.exe. */
export function resolveNpmInvocation({ env = process.env, platform = process.platform, execPath = process.execPath } = {}) {
  const execDir = dirname(execPath)
  const jsCandidates = [
    join(execDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    join(execDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ]
  const npmPath = findExecutableOnHost(platform === 'win32' ? ['npm.cmd', 'npm'] : ['npm'], env, platform)
  if (npmPath) {
    const npmDir = dirname(npmPath)
    jsCandidates.push(
      join(npmDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
      join(npmDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    )
  }
  for (const candidate of [...new Set(jsCandidates)]) {
    if (isRegularFile(candidate)) {
      return { command: execPath, argsPrefix: [candidate], shell: false, source: 'node-npm-cli', npmCliPath: candidate }
    }
  }
  if (platform === 'win32') {
    return { command: npmPath ?? 'npm.cmd', argsPrefix: [], shell: true, source: 'npm-cmd', npmCliPath: '' }
  }
  return { command: npmPath ?? 'npm', argsPrefix: [], shell: false, source: 'npm', npmCliPath: '' }
}

async function defaultNpmRunner({ spec, prefix, env = process.env, signal, onChild, platform = process.platform, execPath = process.execPath, providerId } = {}) {
  const invocation = resolveNpmInvocation({ env, platform, execPath })
  const args = [...invocation.argsPrefix, 'install', '--prefix', prefix, '--no-audit', '--no-fund', '--loglevel=error', spec]
  const childEnv = { ...env, NO_UPDATE_NOTIFIER: '1', npm_config_update_notifier: 'false' }
  // Lifecycle scripts (for example grok's `node bin/postinstall.js`) spawn a
  // bare `node`; make sure the directory of the Node binary running npm is on
  // PATH even when the caller passed a filtered environment.
  const nodeDir = dirname(execPath)
  const currentPath = env.PATH ?? env.Path ?? ''
  childEnv.PATH = `${nodeDir}${delimiter}${currentPath}`
  if (platform === 'win32' || env.Path !== undefined) childEnv.Path = childEnv.PATH
  if (providerId === 'grok-build') {
    // The official @xai-official/grok postinstall writes ~/.grok/bin. Redirect
    // it into the staging slot so the managed install never touches a system
    // installation or any existing GROK_HOME credentials/config.
    childEnv.GROK_HOME = join(prefix, GROK_INSTALL_HOME_DIR)
  }
  return await new Promise((resolvePromise, rejectPromise) => {
    let stderr = ''
    let settled = false
    const finish = (settle, value) => { if (settled) return; settled = true; settle(value) }
    let child
    try {
      child = spawn(invocation.command, args, {
        cwd: prefix,
        env: childEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        shell: invocation.shell === true,
      })
    } catch (error) {
      rejectPromise(fail(500, 'NPM_INSTALL_FAILED', `无法启动 npm：${error.message}`))
      return
    }
    try { onChild?.(child) } catch {}
    child.stdout?.on('data', () => {})
    child.stderr?.on('data', (chunk) => { stderr = `${stderr}${String(chunk)}`.slice(-4000) })
    child.on('error', (error) => finish(rejectPromise, fail(500, 'NPM_INSTALL_FAILED', `npm install 启动失败：${error.message}`)))
    child.on('close', (code) => {
      if (signal?.aborted) finish(rejectPromise, fail(499, 'CANCELLED', '任务已取消'))
      else if (code === 0) finish(resolvePromise, { code })
      else finish(rejectPromise, fail(500, 'NPM_INSTALL_FAILED', `npm install 失败（exit ${code ?? -1}）：${stderr.trim().slice(-800)}`))
    })
  })
}

function normalizeBinField(pkgJson, packageName) {
  const bin = pkgJson?.bin
  if (typeof bin === 'string' && bin.trim().length > 0) {
    const base = packageName.startsWith('@') ? packageName.split('/')[1] : packageName
    return { [base]: bin.trim() }
  }
  if (bin && typeof bin === 'object' && !Array.isArray(bin)) {
    const out = {}
    for (const [key, value] of Object.entries(bin)) if (typeof value === 'string' && value.trim().length > 0) out[key] = value.trim()
    return out
  }
  return {}
}

function isNodeScriptEntry(entryAbs) {
  if (/\.(?:[cm]?js)$/i.test(entryAbs)) return true
  if (/\.(?:exe|com|cmd|bat|ps1)$/i.test(entryAbs)) return false
  const headBuf = readFileHeadSync(entryAbs, 512)
  const head = headBuf.toString('utf8')
  if (/^#!.*\bnode\b/.test(head)) return true
  // Extension-less launchers such as `bin/grok` or `bin/droid` are plain
  // JavaScript files; native executables (ELF/MZ/Mach-O) contain NUL bytes.
  if (headBuf.includes(0)) return false
  return /\b(?:require\s*\(|import\s+[\w{*'"]|module\.exports\b|export\s+(?:default|const|function|class)\b)/.test(head)
}

function findFirstExistingFile(candidates) {
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && isRegularFile(candidate)) return candidate
  }
  return undefined
}

function assertRealInside(baseDir, filePath, label) {
  let realBase
  let realFile
  try { realBase = realpathSync(baseDir) } catch { realBase = resolve(baseDir) }
  try { realFile = realpathSync(filePath) } catch { throw fail(500, 'VERIFY_EXECUTABLE_FAILED', `${label} 不存在：${filePath}`) }
  if (!isPathInside(realBase, realFile)) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', `${label} 解析到托管目录之外：${filePath}`)
  return realFile
}

function inspectNpmInstall(stageDir, spec, catalog) {
  const packageName = catalog.npm.packageName
  const pkgDir = join(stageDir, 'node_modules', ...packageName.split('/'))
  if (!isPathInsideOrSame(stageDir, pkgDir) || !isPathInside(stageDir, pkgDir)) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', `npm 包目录逃逸：${packageName}`)
  const pkgJsonPath = join(pkgDir, 'package.json')
  let pkgJson
  try { pkgJson = JSON.parse(readFileSync(pkgJsonPath, 'utf8')) } catch { throw fail(500, 'NPM_VERIFY_FAILED', `npm install 已完成但无法读取 ${packageName} 的 package.json。`) }
  const actualVersion = typeof pkgJson?.version === 'string' ? pkgJson.version.trim() : ''
  if (actualVersion.length === 0) throw fail(500, 'NPM_VERIFY_FAILED', `${packageName} 的 package.json 缺少 version。`)
  const binField = normalizeBinField(pkgJson, packageName)
  const binName = spec.binNames.find((name) => typeof binField[name] === 'string' && binField[name].length > 0)
    ?? Object.keys(binField)[0]
  if (binName === undefined || typeof binField[binName] !== 'string') throw fail(500, 'NPM_VERIFY_FAILED', `${packageName} 没有可用的 bin 入口。`)
  const entryPath = resolveWithin(pkgDir, binField[binName])
  if (!isRegularFile(entryPath)) throw fail(500, 'NPM_VERIFY_FAILED', `${packageName} 的 bin 入口不存在：${binField[binName]}`)
  const entryReal = assertRealInside(stageDir, entryPath, 'npm bin 入口')
  const dotBin = join(stageDir, 'node_modules', '.bin')
  const nativeCandidates = []
  if (process.platform === 'win32' || catalog.platformKey.startsWith('windows-')) {
    nativeCandidates.push(join(dotBin, `${binName}.exe`))
    if (spec.id === 'grok-build') nativeCandidates.push(join(stageDir, GROK_INSTALL_HOME_DIR, 'bin', `${binName}.exe`))
    nativeCandidates.push(join(pkgDir, 'bin', `${binName}.exe`))
  }
  const nativePath = findFirstExistingFile(nativeCandidates)
  const isWindowsTarget = catalog.platformKey.startsWith('windows-')
  let launchMode
  let commandReal
  let shimReal = ''
  if (nativePath !== undefined && isWindowsTarget) {
    launchMode = 'native'
    commandReal = assertRealInside(stageDir, nativePath, '原生可执行文件')
  } else if (isNodeScriptEntry(entryReal)) {
    launchMode = 'node'
    commandReal = entryReal
    const shimPath = findFirstExistingFile(isWindowsTarget
      ? [join(dotBin, `${binName}.cmd`), join(dotBin, `${binName}.exe`)]
      : [join(dotBin, binName)])
    if (shimPath !== undefined) shimReal = assertRealInside(stageDir, shimPath, '命令 shim')
  } else {
    launchMode = 'native'
    commandReal = entryReal
  }
  const toRel = (abs) => relative(stageDir, abs).split(sep).join('/')
  return {
    registryId: catalog.registryId,
    distribution: 'npm',
    launchMode,
    command: toRel(commandReal),
    shim: shimReal.length > 0 ? toRel(shimReal) : '',
    binName,
    argsPrefix: [],
    args: [...catalog.npm.args],
    env: { ...catalog.npm.env },
    version: actualVersion,
    adapterRegistryVersion: catalog.lockedVersion,
    npmPackage: packageName,
    integrityMode: 'npm-registry',
    integrityVerified: true,
    sha256: '',
    sha512: '',
  }
}

// ---------------------------------------------------------------------------
// Managed launch resolution (pure read of active.json)
// ---------------------------------------------------------------------------

function readActiveJson(providerDir) {
  try {
    const raw = JSON.parse(readFileSync(join(providerDir, 'active.json'), 'utf8'))
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
    return raw
  } catch {
    return undefined
  }
}

function verifySlotExecutable(slotDir, active) {
  const normalized = normalizeArchiveEntryName(active?.command)
  if (normalized.length === 0) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', '托管清单缺少有效的可执行文件相对路径。')
  const abs = resolveWithin(slotDir, normalized)
  let real
  try { real = realpathSync(abs) } catch { throw fail(500, 'VERIFY_EXECUTABLE_FAILED', `托管客户端可执行文件不存在：${active.command}`) }
  const realSlot = realpathSync(slotDir)
  if (!isPathInside(realSlot, real)) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', `托管客户端可执行文件解析到槽位之外：${active.command}`)
  let st
  try { st = statSync(real) } catch { throw fail(500, 'VERIFY_EXECUTABLE_FAILED', `无法读取托管客户端可执行文件：${active.command}`) }
  if (!st.isFile()) throw fail(500, 'VERIFY_EXECUTABLE_FAILED', `托管客户端入口不是常规文件：${active.command}`)
  return real
}

/**
 * Resolve a managed client's active slot into a launch descriptor. Never
 * throws: missing/corrupt state returns `{ installed: false, ... }`.
 */
export function resolveManagedClientLaunch(providerId, options = {}) {
  const id = typeof providerId === 'string' ? providerId.trim().toLowerCase() : ''
  const spec = AGENT_CLIENT_SPECS[id]
  if (!spec) return { installed: false, providerId: id, kind: 'unknown', supported: false }
  if (spec.installKind === 'external') return { installed: false, providerId: id, kind: 'external', supported: false }
  const {
    env = process.env,
    platform = process.platform,
    arch = process.arch,
    execPath = process.execPath,
    registryAgents,
  } = options
  const providerDir = clientDir(id, env)
  const active = readActiveJson(providerDir)
  if (active === undefined || active.providerId !== id) return { installed: false, providerId: id, kind: 'managed', supported: true }
  const slotId = typeof active.slotId === 'string' ? active.slotId : ''
  if (!/^[A-Za-z0-9._-]+$/.test(slotId) || slotId === '.' || slotId === '..') return { installed: false, providerId: id, kind: 'managed', supported: true, corrupt: true }
  const versionsDir = resolve(providerDir, 'versions')
  const slotDir = resolve(versionsDir, slotId)
  if (!isPathInside(versionsDir, slotDir)) return { installed: false, providerId: id, kind: 'managed', supported: true, corrupt: true }
  let entryAbs
  try { entryAbs = verifySlotExecutable(slotDir, active) } catch { return { installed: false, providerId: id, kind: 'managed', supported: true, corrupt: true, reason: 'executable-missing' } }
  const launchMode = active.launchMode === 'node' ? 'node' : 'native'
  let shimPath = ''
  if (launchMode === 'node' && typeof active.shim === 'string' && active.shim.length > 0) {
    try { shimPath = verifySlotExecutable(slotDir, { command: active.shim }) } catch { shimPath = '' }
  }
  const directCommand = launchMode === 'node' ? (shimPath.length > 0 ? shimPath : entryAbs) : entryAbs
  let lockedVersion = ''
  try {
    const row = resolveClientCatalog({ platform, arch, registryAgents }).find((item) => item.id === id)
    lockedVersion = row?.lockedVersion ?? ''
  } catch {}
  return {
    installed: true,
    providerId: id,
    kind: 'managed',
    name: spec.name,
    version: typeof active.version === 'string' ? active.version : '',
    lockedVersion,
    slotId,
    slotDir,
    launchMode,
    command: launchMode === 'node' ? execPath : entryAbs,
    argsPrefix: launchMode === 'node' ? [entryAbs] : [],
    binPath: entryAbs,
    directCommand,
    shimPath,
    distribution: active.distribution === 'binary' ? 'binary' : 'npm',
    integrityMode: typeof active.integrityMode === 'string' ? active.integrityMode : '',
    integrityVerified: active.integrityVerified === true,
    sha256: typeof active.sha256 === 'string' ? active.sha256 : '',
    sha512: typeof active.sha512 === 'string' ? active.sha512 : '',
    args: Array.isArray(active.args) ? [...active.args] : [],
    env: active.env && typeof active.env === 'object' ? { ...active.env } : {},
    installedAt: typeof active.installedAt === 'string' ? active.installedAt : '',
    npmPackage: typeof active.npmPackage === 'string' ? active.npmPackage : '',
    requestedTarget: typeof active.requestedTarget === 'string' ? active.requestedTarget : '',
  }
}

// ---------------------------------------------------------------------------
// System install detection and cached version probing
// ---------------------------------------------------------------------------

const systemVersionCache = new Map()
const systemVersionInflight = new Map()

export function clearClientSystemVersionCache(providerId) {
  if (providerId === undefined) { systemVersionCache.clear(); return }
  const id = String(providerId).trim().toLowerCase()
  for (const key of [...systemVersionCache.keys()]) {
    if (key.startsWith(`${id}|`)) systemVersionCache.delete(key)
  }
}

function extractVersionToken(text) {
  const match = /v?(\d+\.\d+(?:\.\d+)?(?:[-+][0-9A-Za-z.-]+)?)/.exec(String(text ?? ''))
  return match ? match[1] : ''
}

/** Run `<file> --version` with a short hard timeout and extract the first version token. */
export function probeExecutableVersion(file, { timeoutMs = DEFAULT_PROBE_TIMEOUT_MS, platform = process.platform, env } = {}) {
  if (typeof file !== 'string' || file.length === 0) return ''
  try {
    const result = spawnSync(file, ['--version'], {
      encoding: 'utf8',
      timeout: Math.max(1, Number(timeoutMs) || DEFAULT_PROBE_TIMEOUT_MS),
      windowsHide: true,
      shell: platform === 'win32' && /\.(?:cmd|bat)$/i.test(file),
      env: env && typeof env === 'object' ? env : process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const text = `${result?.stdout ?? ''}\n${result?.stderr ?? ''}`
    return extractVersionToken(text)
  } catch {
    return ''
  }
}

/**
 * Asynchronous `<file> --version` probe. The child process is spawned instead
 * of spawnSync so concurrent status probes do not block the Node event loop.
 */
export function probeExecutableVersionAsync(file, { timeoutMs = DEFAULT_PROBE_TIMEOUT_MS, platform = process.platform, env } = {}) {
  return new Promise((resolvePromise) => {
    if (typeof file !== 'string' || file.length === 0) {
      resolvePromise('')
      return
    }
    const limit = Math.max(1, Number(timeoutMs) || DEFAULT_PROBE_TIMEOUT_MS)
    let settled = false
    let timer
    let child
    let stdout = ''
    let stderr = ''
    const finish = (value) => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      resolvePromise(value)
    }
    try {
      child = spawn(file, ['--version'], {
        windowsHide: true,
        shell: platform === 'win32' && /\.(?:cmd|bat)$/i.test(file),
        env: env && typeof env === 'object' ? env : process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch {
      finish('')
      return
    }
    child?.stdout?.on('data', (chunk) => { stdout += String(chunk) })
    child?.stderr?.on('data', (chunk) => { stderr += String(chunk) })
    child?.once?.('error', () => finish(''))
    child?.once?.('close', () => finish(extractVersionToken(`${stdout}\n${stderr}`)))
    timer = setTimeout(() => {
      try { child?.kill?.() } catch {}
      if (platform === 'win32' && typeof child?.pid === 'number' && child.pid > 0) {
        try {
          const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
          killer.on?.('error', () => {})
          killer.unref?.()
        } catch {}
      } else if (platform !== 'win32') {
        try { void terminateChildTree(child, platform) } catch {}
      }
      finish('')
    }, limit)
    timer.unref?.()
  })
}

function rememberSystemVersion(cache, key, version, ttl, now = Date.now()) {
  for (const [oldKey, entry] of [...cache]) {
    if (entry === null || typeof entry !== 'object' || now - entry.at >= ttl) cache.delete(oldKey)
  }
  cache.delete(key)
  cache.set(key, { version, at: now })
  while (cache.size > MAX_SYSTEM_VERSION_CACHE) {
    const oldestKey = cache.keys().next().value
    if (oldestKey === undefined) break
    cache.delete(oldestKey)
  }
}

function findSystemExecutable(spec, { env, platform }) {
  if (spec.id === 'grok-build') {
    const root = typeof env.GROK_HOME === 'string' && env.GROK_HOME.trim().length > 0 ? env.GROK_HOME.trim() : join(homedir(), '.grok')
    const candidates = platform === 'win32'
      ? [join(root, 'bin', 'grok.exe'), join(root, 'bin', 'grok')]
      : [join(root, 'bin', 'grok'), join(root, 'bin', 'grok.exe')]
    for (const candidate of candidates) {
      if (isRegularFile(candidate)) return candidate
    }
  }
  if (spec.id === 'google-ai-plan') {
    // Official agy installer locations: %LOCALAPPDATA%\agy\bin\agy.exe on
    // Windows and ~/.local/bin/agy(.exe) everywhere, then PATH.
    const homeBin = join(homedir(), '.local', 'bin')
    const candidates = [
      ...(env.LOCALAPPDATA ? [join(env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe')] : []),
      ...(platform === 'win32' ? [join(homeBin, 'agy.exe'), join(homeBin, 'agy')] : [join(homeBin, 'agy'), join(homeBin, 'agy.exe')]),
    ]
    for (const candidate of candidates) {
      if (isRegularFile(candidate)) return candidate
    }
  }
  return findExecutableOnHost(spec.systemCommands ?? [], env, platform)
}

async function detectSystemInstall(spec, options) {
  const { env = process.env, platform = process.platform, forceRefresh = false } = options
  const systemPath = findSystemExecutable(spec, { env, platform }) ?? ''
  let systemVersion = ''
  if (systemPath.length > 0) {
    const cache = options.versionCache instanceof Map ? options.versionCache : systemVersionCache
    const key = `${spec.id}|${platform}|${systemPath}`
    const ttl = Number.isFinite(options.versionCacheTtlMs) ? Number(options.versionCacheTtlMs) : SYSTEM_VERSION_CACHE_TTL_MS
    const cached = cache.get(key)
    if (!forceRefresh && cached !== undefined && Date.now() - cached.at < ttl) {
      systemVersion = cached.version
    } else {
      const probeOptions = { timeoutMs: options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS, platform, providerId: spec.id }
      if (typeof options.probeSystemVersion === 'function') {
        try {
          const value = await options.probeSystemVersion(systemPath, probeOptions)
          systemVersion = typeof value === 'string' ? value : ''
        } catch {
          systemVersion = ''
        }
      } else {
        let inflight = systemVersionInflight.get(key)
        if (inflight === undefined) {
          const created = probeExecutableVersionAsync(systemPath, { timeoutMs: probeOptions.timeoutMs, platform, env })
            .then((value) => typeof value === 'string' ? value : '')
            .catch(() => '')
            .finally(() => {
              if (systemVersionInflight.get(key) === created) systemVersionInflight.delete(key)
            })
          inflight = created
          systemVersionInflight.set(key, created)
        }
        systemVersion = await inflight
      }
      rememberSystemVersion(cache, key, systemVersion, ttl)
    }
  }
  return { systemInstalled: systemPath.length > 0, systemPath, systemVersion }
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

function effectiveSourceFor(spec, catalog, preference, managedInstalled, systemInstalled, env, platform) {
  if (spec.installKind === 'external') return 'external'
  const order = preference === 'system' ? ['system', 'managed'] : ['managed', 'system']
  for (const candidate of order) {
    if (candidate === 'managed' && managedInstalled) return 'managed'
    if (candidate === 'system' && systemInstalled) return 'system'
  }
  if (spec.id !== 'grok-build' && catalog.npm !== null && findExecutableOnHost(['npx'], env, platform) !== undefined) return 'npx'
  return 'missing'
}

/** Public status of one Agent client (managed slot, system install, preference, job). */
export async function getAgentClientStatus(providerId, options = {}) {
  const id = typeof providerId === 'string' ? providerId.trim().toLowerCase() : ''
  if (FORBIDDEN_CLIENT_PROVIDER_IDS.includes(id)) throw fail(400, 'FORBIDDEN_PROVIDER', `Agent Provider "${id}" is permanently unsupported in Provider Hub`)
  const spec = AGENT_CLIENT_SPECS[id]
  if (!spec) throw fail(400, 'UNKNOWN_PROVIDER', `未知 Agent 客户端：${providerId}`)
  const { env = process.env, platform = process.platform, arch = process.arch } = options
  const catalog = resolveClientCatalog(options).find((row) => row.id === id)
  const state = loadClientState(env).providers[id] ?? normalizeStateEntry(undefined)
  const managed = resolveManagedClientLaunch(id, options)
  const managedInstalled = managed.installed === true
  const { systemInstalled, systemPath, systemVersion } = await detectSystemInstall(spec, options)
  const preference = normalizePreference(state.sourcePreference)
  const job = jobs.get(id)
  const effectiveSource = effectiveSourceFor(spec, catalog ?? { npm: null }, preference, managedInstalled, systemInstalled, env, platform)
  return {
    id: spec.id,
    name: spec.name,
    installKind: spec.installKind,
    registryId: spec.registryId,
    distribution: spec.distribution,
    lockedVersion: catalog?.lockedVersion ?? '',
    platformKey: catalog?.platformKey ?? '',
    platformSupported: catalog?.platformSupported === true,
    unsupportedReason: catalog?.unsupportedReason ?? '',
    registrySource: catalog?.registrySource ?? '',
    integrityMode: catalog?.integrityMode ?? '',
    managedInstalled,
    managedVersion: managedInstalled ? managed.version : '',
    managed: managedInstalled ? {
      version: managed.version,
      slotId: managed.slotId,
      installedAt: managed.installedAt,
      requestedTarget: managed.requestedTarget,
      distribution: managed.distribution,
      launchMode: managed.launchMode,
      integrityMode: managed.integrityMode,
      integrityVerified: managed.integrityVerified,
      sha256: managed.sha256,
      sha512: managed.sha512,
      npmPackage: managed.npmPackage,
    } : null,
    systemInstalled,
    systemPath,
    systemVersion,
    sourcePreference: preference,
    conflict: spec.installKind === 'managed' && systemInstalled && !managedInstalled ? 'system-installed' : '',
    effectiveSource,
    systemAdopted: Boolean(systemInstalled && !managedInstalled && effectiveSource === 'system'),
    pendingCleanup: state.pendingCleanup === true,
    pendingCleanupSlots: [...state.pendingCleanupSlots],
    job: job ? snapshotJob(job) : null,
  }
}

/** GET payload: catalog + managed/system state for all 12 providers. */
export async function listAgentClientsStatus(options = {}) {
  const { env = process.env, platform = process.platform, arch = process.arch, refresh = false } = options
  const statusOptions = { ...options, env, platform, arch, forceRefresh: refresh || options.forceRefresh === true }
  if (refresh === true) {
    clearClientSystemVersionCache()
    retryPendingCleanup({ env })
  }
  cleanupStaleClientStaging({ env })
  const registry = loadAdapterRegistry({ registryAgents: options.registryAgents })
  const providers = await Promise.all(CLIENT_PROVIDER_IDS.map((id) => getAgentClientStatus(id, statusOptions)))
  return {
    version: 1,
    clientsRoot: clientsRoot(env),
    platformKey: platformKeyFor(platform, arch),
    platform,
    arch,
    registrySource: registry.source,
    registryPath: registry.path,
    providers,
    jobs: [...jobs.values()].map(snapshotJob),
  }
}

// ---------------------------------------------------------------------------
// Cleanup: stale staging dirs, old slots, pendingCleanup retries
// ---------------------------------------------------------------------------

/** Remove leftover `staging-*` directories that do not belong to a running job. */
export function cleanupStaleClientStaging({ env = process.env } = {}) {
  const removed = []
  const root = clientsRoot(env)
  const keep = new Set()
  for (const job of jobs.values()) {
    if (job.status === 'running' && typeof job.stageDir === 'string' && job.stageDir.length > 0) keep.add(resolve(job.stageDir))
  }
  let dirents
  try { dirents = readdirSync(root, { withFileTypes: true }) } catch { return removed }
  for (const dirent of dirents) {
    if (!dirent.isDirectory()) continue
    const providerDir = join(root, dirent.name)
    let children
    try { children = readdirSync(providerDir, { withFileTypes: true }) } catch { continue }
    for (const child of children) {
      if (!child.isDirectory() || !child.name.startsWith('staging-')) continue
      const target = join(providerDir, child.name)
      if (keep.has(resolve(target))) continue
      try { rmSync(target, { recursive: true, force: true }); removed.push(target) } catch {}
    }
  }
  return removed
}

function versionSlotNames(providerDir) {
  try {
    return readdirSync(join(providerDir, 'versions'), { withFileTypes: true })
      .filter((dirent) => dirent.isDirectory() && /^[A-Za-z0-9._-]+$/.test(dirent.name) && dirent.name !== '.' && dirent.name !== '..')
      .map((dirent) => dirent.name)
  } catch {
    return []
  }
}

/** Best-effort removal of every version slot except keepSlotId; returns locked leftovers. */
function cleanupVersionSlots(providerDir, keepSlotId) {
  const remaining = []
  for (const name of versionSlotNames(providerDir)) {
    if (typeof keepSlotId === 'string' && keepSlotId.length > 0 && name === keepSlotId) continue
    const target = join(providerDir, 'versions', name)
    try {
      rmSync(target, { recursive: true, force: true })
      if (existsSync(target)) remaining.push(name)
    } catch {
      remaining.push(name)
    }
  }
  return remaining
}

/** Retry pendingCleanup for one provider (or every provider with pending slots). */
export function retryPendingCleanup({ env = process.env, providerId } = {}) {
  const state = loadClientState(env)
  const ids = providerId !== undefined ? [String(providerId).trim().toLowerCase()] : Object.keys(state.providers)
  let changed = false
  for (const id of ids) {
    const entry = state.providers[id]
    if (!entry || entry.pendingCleanup !== true) continue
    const providerDir = clientDir(id, env)
    const active = readActiveJson(providerDir)
    const keepSlotId = typeof active?.slotId === 'string' && /^[A-Za-z0-9._-]+$/.test(active.slotId) ? active.slotId : ''
    const remaining = cleanupVersionSlots(providerDir, keepSlotId)
    state.providers[id] = { ...entry, pendingCleanup: remaining.length > 0, pendingCleanupSlots: remaining }
    changed = true
  }
  if (changed) saveClientState(state, env)
  return state
}

// ---------------------------------------------------------------------------
// Jobs: single-flight per provider, progress, cancellation
// ---------------------------------------------------------------------------

const jobs = new Map()

function snapshotJob(job) {
  return {
    id: job.id,
    providerId: job.providerId,
    action: job.action,
    mode: job.mode,
    target: job.target,
    status: job.status,
    phase: job.phase,
    startedAt: job.startedAt,
    updatedAt: job.updatedAt,
    finishedAt: job.finishedAt ?? null,
    bytesDownloaded: job.bytesDownloaded ?? 0,
    totalBytes: job.totalBytes ?? 0,
    percent: job.percent ?? 0,
    error: job.error ?? '',
    errorCode: job.errorCode ?? '',
    result: job.result ?? null,
    cancelRequested: job.cancelRequested === true,
    logs: Array.isArray(job.logs) ? [...job.logs] : [],
  }
}

function pushJobLog(job, line) {
  if (!Array.isArray(job.logs)) job.logs = []
  const text = String(line ?? '').slice(0, 300)
  if (text.length === 0) return
  job.logs.push(text)
  if (job.logs.length > 20) job.logs.splice(0, job.logs.length - 20)
}

export function snapshotAgentClientJob(job) {
  return job ? snapshotJob(job) : null
}

export function getAgentClientJobs() {
  return [...jobs.values()].map(snapshotJob)
}

export function getAgentClientJob(providerId) {
  const job = jobs.get(String(providerId ?? '').trim().toLowerCase())
  return job ? snapshotJob(job) : null
}

/** Wait until the job for providerId (or a job id) settles or timeoutMs elapses. */
export async function waitForAgentClientJob(providerOrJobId, { timeoutMs = 120_000 } = {}) {
  const key = String(providerOrJobId ?? '')
  let job = jobs.get(key)
  if (!job) {
    for (const candidate of jobs.values()) if (candidate.id === key) { job = candidate; break }
  }
  if (!job) return null
  if (job.status !== 'running') return snapshotJob(job)
  let timer
  try {
    return await Promise.race([
      job.promise,
      new Promise((resolvePromise) => { timer = setTimeout(() => resolvePromise(snapshotJob(job)), Math.max(1, timeoutMs)) }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

async function terminateChildTree(child, platform = process.platform) {
  if (!child) return
  const pid = typeof child.pid === 'number' ? child.pid : undefined
  if (pid !== undefined && platform === 'win32') {
    try { spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 5000 }) } catch {}
  }
  if (pid !== undefined && platform !== 'win32') {
    try { child.kill('SIGTERM') } catch {}
    await new Promise((resolvePromise) => {
      let timer
      const done = () => { if (timer !== undefined) clearTimeout(timer); resolvePromise() }
      timer = setTimeout(done, 1200)
      timer.unref?.()
      try { child.once?.('close', done) } catch { done() }
    })
  }
  try { child.kill?.() } catch {}
}

async function notifyMutated(providerId, action, options, job) {
  if (typeof options?.onMutated !== 'function') return
  try {
    await options.onMutated({ providerId, action, ...(job ? { job: snapshotJob(job) } : {}) })
  } catch {}
}

async function cancelClientJob(providerId, options) {
  const job = jobs.get(providerId)
  if (!job || job.status !== 'running') return null
  job.cancelRequested = true
  job.updatedAt = Date.now()
  try { job.abortController?.abort() } catch {}
  const child = job.child
  if (child) await terminateChildTree(child, options.platform ?? process.platform)
  await Promise.race([job.promise, delay(5000)])
  return snapshotJob(job)
}

function startClientJob({ providerId, action, mode, target, options }) {
  const existing = jobs.get(providerId)
  if (existing?.status === 'running') {
    throw fail(409, 'JOB_IN_PROGRESS', `${AGENT_CLIENT_SPECS[providerId].name} 已有进行中的任务（${existing.action}）`, { job: snapshotJob(existing) })
  }
  const now = Date.now()
  const id = `job-${providerId}-${now.toString(36)}-${randomUUID().slice(0, 8)}`
  const job = {
    id,
    providerId,
    action,
    mode,
    target,
    status: 'running',
    phase: 'prepare',
    startedAt: now,
    updatedAt: now,
    finishedAt: null,
    bytesDownloaded: 0,
    totalBytes: 0,
    percent: 0,
    error: '',
    errorCode: '',
    result: null,
    cancelRequested: false,
    abortController: new AbortController(),
    child: null,
    stageDir: '',
    logs: [],
    promise: null,
  }
  jobs.set(providerId, job)
  const jobOptions = { ...options }
  pushJobLog(job, `开始${mode === 'upgrade' ? '升级' : mode === 'takeover' ? '接管安装' : '安装'} ${AGENT_CLIENT_SPECS[providerId].name}（${mode}，target=${target}）`)
  job.promise = (async () => {
    let mutated = false
    try {
      await performClientJob(job, jobOptions)
      job.status = 'succeeded'
      job.phase = 'done'
      job.error = ''
      job.errorCode = ''
      pushJobLog(job, `任务完成：版本 ${job.result?.version ?? ''}，槽位 ${job.result?.slotId ?? ''}`)
      mutated = true
    } catch (error) {
      if ((error instanceof AgentClientError && error.code === 'CANCELLED') || job.cancelRequested) {
        job.status = 'cancelled'
        job.errorCode = 'CANCELLED'
        job.error = '任务已取消'
        pushJobLog(job, '任务已取消，已清理 staging 临时目录')
      } else {
        job.status = 'failed'
        job.errorCode = (error instanceof AgentClientError ? error.code : '') || 'JOB_FAILED'
        job.error = String(error?.message ?? error).slice(0, 800)
        pushJobLog(job, `任务失败（${job.errorCode}）：${job.error}`)
      }
    } finally {
      job.finishedAt = Date.now()
      job.updatedAt = job.finishedAt
      job.child = null
      job.abortController = null
    }
    if (mutated) await notifyMutated(job.providerId, job.action, jobOptions, job)
    return snapshotJob(job)
  })()
  job.promise.catch(() => {})
  return job
}

function normalizeBinaryCmd(cmd) {
  const normalized = normalizeArchiveEntryName(String(cmd ?? ''))
  if (normalized.length === 0) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', '注册表缺少二进制入口文件名。')
  return normalized
}

function installSingleBinaryFile({ sourcePath, destinationDir, cmd, platform }) {
  const normalized = normalizeBinaryCmd(cmd)
  if (normalized.includes('/')) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', `单文件二进制入口不能包含子目录：${cmd}`)
  const target = resolveWithin(destinationDir, normalized)
  mkdirSync(dirname(target), { recursive: true })
  copyFileSync(sourcePath, target)
  if (platform !== 'win32') { try { chmodSync(target, 0o755) } catch {} }
  return normalized
}

function buildBinaryActive({ installedRel, binary, catalog, integrityMode, integrityVerified, sha256, sha512, platform }) {
  return {
    registryId: catalog.registryId,
    distribution: 'binary',
    launchMode: 'native',
    command: installedRel,
    shim: '',
    binName: basename(installedRel),
    argsPrefix: [],
    args: [...(binary.args ?? [])],
    env: { ...(binary.env ?? {}) },
    version: catalog.lockedVersion,
    adapterRegistryVersion: catalog.lockedVersion,
    archiveUrl: binary.archiveUrl,
    archiveKind: binary.archiveKind,
    integrityMode,
    integrityVerified,
    sha256,
    sha512: sha512 ?? '',
  }
}

async function performClientJob(job, options) {
  const { env = process.env, platform = process.platform, execPath = process.execPath } = options
  const providerId = job.providerId
  const spec = AGENT_CLIENT_SPECS[providerId]
  const catalog = resolveClientCatalog(options).find((row) => row.id === providerId)
  const providerDir = clientDir(providerId, env)
  const versionsDir = join(providerDir, 'versions')
  const stageDir = join(providerDir, `staging-${job.id}`)
  const abortSignal = job.abortController.signal
  const checkCancelled = () => {
    if (job.cancelRequested || abortSignal.aborted) throw fail(499, 'CANCELLED', '任务已取消')
  }
  try {
    if (!catalog || catalog.platformSupported !== true) throw fail(400, 'PLATFORM_UNSUPPORTED', catalog?.unsupportedReason || `当前平台不支持 ${spec.name}。`)
    mkdirSync(versionsDir, { recursive: true })
    rmSync(stageDir, { recursive: true, force: true })
    mkdirSync(stageDir, { recursive: true })
    job.stageDir = stageDir
    job.updatedAt = Date.now()
    pushJobLog(job, `创建 staging 目录：staging-${job.id}`)
    let active
    if (catalog.distribution === 'npm') {
      job.phase = 'install'
      job.updatedAt = Date.now()
      const packageName = catalog.npm.packageName
      const wantLatest = job.target === 'latest'
      const specText = wantLatest ? `${packageName}@latest` : `${packageName}@${catalog.lockedVersion}`
      job.npmSpec = specText
      pushJobLog(job, `npm install ${specText}（--prefix staging）`)
      const runner = typeof options.npmRunner === 'function' ? options.npmRunner : defaultNpmRunner
      await runner({
        spec: specText,
        prefix: stageDir,
        env,
        signal: abortSignal,
        onChild: (child) => { job.child = child },
        platform,
        execPath,
        providerId,
        packageName,
        requestedVersion: wantLatest ? 'latest' : catalog.lockedVersion,
        args: ['install', '--prefix', stageDir, '--no-audit', '--no-fund', '--loglevel=error', specText],
      })
      checkCancelled()
      pushJobLog(job, `npm install 完成：${specText}`)
      job.phase = 'verify-install'
      active = inspectNpmInstall(stageDir, spec, catalog)
      pushJobLog(job, `校验 npm 包 ${packageName}@${active.version}（launchMode=${active.launchMode}）`)
      active.requestedTarget = job.target
    } else {
      const binary = catalog.binary
      const archiveKind = binary.archiveKind
      const suffix = archiveKind === 'zip' ? '.zip' : archiveKind === 'tar.gz' ? '.tar.gz' : '.bin'
      const downloadPath = join(stageDir, `.download-${job.id.replace(/[^A-Za-z0-9._-]/g, '_')}${suffix}`)
      job.phase = 'download'
      job.bytesDownloaded = 0
      job.totalBytes = 0
      job.percent = 0
      job.updatedAt = Date.now()
      pushJobLog(job, `下载开始：${binary.archiveUrl}`)
      const download = await downloadOfficialFile({
        url: binary.archiveUrl,
        destPath: downloadPath,
        allowedHosts: allowedDownloadHosts(binary.archiveUrl),
        fetchImpl: options.fetchImpl ?? globalThis.fetch,
        allowTestHttp: options.allowTestHttp === true,
        maxBytes: options.maxDownloadBytes ?? MAX_DOWNLOAD_BYTES,
        timeoutMs: options.downloadTimeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS,
        maxRedirects: options.maxRedirects ?? MAX_REDIRECTS,
        signal: abortSignal,
        onProgress: (progress) => {
          job.bytesDownloaded = progress.bytesDownloaded
          job.totalBytes = progress.totalBytes
          job.percent = progress.percent
          job.updatedAt = Date.now()
        },
      })
      checkCancelled()
      job.phase = 'verify'
      job.updatedAt = Date.now()
      job.sha256 = download.sha256
      job.sha512 = download.sha512
      pushJobLog(job, `下载完成：${download.bytes} 字节，sha256=${download.sha256}，sha512=${download.sha512}`)
      let integrityMode = 'https-only'
      let integrityVerified = false
      if (typeof binary.sha512 === 'string' && binary.sha512.length > 0) {
        if (download.sha512.toLowerCase() !== binary.sha512.toLowerCase()) {
          throw fail(400, 'SHA512_MISMATCH', `SHA-512 校验失败：期望 ${binary.sha512}，实际 ${download.sha512}`)
        }
        integrityMode = 'sha512'
        integrityVerified = true
        pushJobLog(job, `SHA-512 校验通过：${download.sha512}`)
        if (typeof binary.sha256 === 'string' && binary.sha256.length > 0 && download.sha256.toLowerCase() !== binary.sha256.toLowerCase()) {
          throw fail(400, 'SHA256_MISMATCH', `SHA-256 校验失败：期望 ${binary.sha256}，实际 ${download.sha256}`)
        }
      } else if (typeof binary.sha256 === 'string' && binary.sha256.length > 0) {
        if (download.sha256.toLowerCase() !== binary.sha256.toLowerCase()) {
          throw fail(400, 'SHA256_MISMATCH', `SHA-256 校验失败：期望 ${binary.sha256}，实际 ${download.sha256}`)
        }
        integrityMode = 'sha256'
        integrityVerified = true
        pushJobLog(job, `SHA-256 校验通过：${download.sha256}`)
      } else {
        pushJobLog(job, `上游未提供 sha256/sha512，按 https-only 记录实际 sha256=${download.sha256}`)
      }
      job.phase = 'extract'
      job.updatedAt = Date.now()
      pushJobLog(job, archiveKind === 'single' ? `安装单文件二进制：${binary.cmd}` : `校验并解压 ${archiveKind} 归档到 staging`)
      let installedRel
      if (archiveKind === 'single') {
        installedRel = installSingleBinaryFile({ sourcePath: downloadPath, destinationDir: stageDir, cmd: binary.cmd, platform })
      } else {
        const extractor = typeof options.extractArchive === 'function' ? options.extractArchive : extractArchiveSafely
        await extractor({ archivePath: downloadPath, destinationDir: stageDir, kind: archiveKind, url: binary.archiveUrl, cmd: binary.cmd })
        checkCancelled()
        installedRel = normalizeBinaryCmd(binary.cmd)
      }
      try { rmSync(downloadPath, { force: true }) } catch {}
      active = buildBinaryActive({ installedRel, binary, catalog, integrityMode, integrityVerified, sha256: download.sha256, sha512: download.sha512, platform })
      if (platform !== 'win32') {
        const executablePath = resolveWithin(stageDir, active.command)
        try { chmodSync(executablePath, 0o755) } catch {}
      }
      pushJobLog(job, `解压/安装完成，入口 ${active.command}`)
      active.requestedTarget = job.target
    }
    checkCancelled()
    job.phase = 'verify-install'
    job.updatedAt = Date.now()
    verifySlotExecutable(stageDir, active)
    pushJobLog(job, `staging 可执行文件验收通过：${active.command}`)
    job.phase = 'activate'
    job.updatedAt = Date.now()
    const safeVersion = String(active.version || '0').replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 40)
    const slotId = `${catalog.distribution}-${safeVersion}-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`
    const slotDir = join(versionsDir, slotId)
    renameSync(stageDir, slotDir)
    job.stageDir = ''
    active.slotId = slotId
    active.installedAt = new Date().toISOString()
    verifySlotExecutable(slotDir, active)
    atomicWriteJson(join(providerDir, 'active.json'), { version: 1, providerId, ...active })
    pushJobLog(job, `已原子切换到槽位 versions/${slotId}（版本 ${active.version}）`)
    job.phase = 'cleanup'
    job.updatedAt = Date.now()
    const state = loadClientState(env)
    const previous = state.providers[providerId] ?? normalizeStateEntry(undefined)
    const remaining = cleanupVersionSlots(providerDir, slotId)
    const preference = job.mode === 'upgrade' ? previous.sourcePreference : 'managed'
    const nextEntry = { sourcePreference: normalizePreference(preference), pendingCleanup: remaining.length > 0, pendingCleanupSlots: remaining }
    saveClientState(withProviderState(state, providerId, nextEntry), env)
    if (remaining.length > 0) pushJobLog(job, `旧槽位被占用（${remaining.join(', ')}），已记录 pendingCleanup=true 等待下次清理`)
    else pushJobLog(job, '旧槽位清理完成')
    job.result = {
      providerId,
      version: active.version,
      slotId,
      launchMode: active.launchMode,
      integrityMode: active.integrityMode,
      integrityVerified: active.integrityVerified,
      sha256: active.sha256 ?? '',
      sha512: active.sha512 ?? '',
      requestedTarget: job.target,
      sourcePreference: nextEntry.sourcePreference,
      pendingCleanup: nextEntry.pendingCleanup,
      pendingCleanupSlots: remaining,
    }
    job.pendingCleanup = nextEntry.pendingCleanup
    job.updatedAt = Date.now()
  } finally {
    if (typeof job.stageDir === 'string' && job.stageDir.length > 0) {
      const leftover = job.stageDir
      job.stageDir = ''
      try { rmSync(leftover, { recursive: true, force: true }) } catch {}
    }
  }
}

// ---------------------------------------------------------------------------
// Action facade
// ---------------------------------------------------------------------------

function assertKnownClient(providerId) {
  const key = typeof providerId === 'string' ? providerId.trim().toLowerCase() : ''
  if (FORBIDDEN_CLIENT_PROVIDER_IDS.includes(key)) {
    throw fail(400, 'FORBIDDEN_PROVIDER', `Agent Provider "${key}" is permanently unsupported in Provider Hub`)
  }
  const spec = AGENT_CLIENT_SPECS[key]
  if (!spec) throw fail(400, 'UNKNOWN_PROVIDER', `未知 Agent 客户端：${String(providerId ?? '')}`)
  return spec
}

function setSourcePreferenceValue(providerId, preference, env) {
  const state = loadClientState(env)
  const previous = state.providers[providerId] ?? normalizeStateEntry(undefined)
  const nextEntry = { ...previous, sourcePreference: normalizePreference(preference) }
  saveClientState(withProviderState(state, providerId, nextEntry), env)
}

async function uninstallManagedClient(providerId, { env = process.env, preference = 'auto' } = {}) {
  const providerDir = clientDir(providerId, env)
  try {
    rmSync(join(providerDir, 'active.json'), { force: true })
  } catch (error) {
    throw fail(500, 'UNINSTALL_FAILED', `无法清除托管清单 active.json：${error.message}`)
  }
  const remaining = cleanupVersionSlots(providerDir, undefined)
  try {
    for (const dirent of readdirSync(providerDir, { withFileTypes: true })) {
      if (dirent.isDirectory() && dirent.name.startsWith('staging-')) {
        const staging = join(providerDir, dirent.name)
        let inUse = false
        for (const job of jobs.values()) {
          if (job.status === 'running' && typeof job.stageDir === 'string' && resolve(job.stageDir) === resolve(staging)) inUse = true
        }
        if (inUse) continue
        try { rmSync(staging, { recursive: true, force: true }) } catch {}
      }
    }
  } catch {}
  const state = loadClientState(env)
  const nextEntry = { sourcePreference: normalizePreference(preference), pendingCleanup: remaining.length > 0, pendingCleanupSlots: remaining }
  saveClientState(withProviderState(state, providerId, nextEntry), env)
  return { pendingCleanup: nextEntry.pendingCleanup, pendingCleanupSlots: [...remaining] }
}

/**
 * Execute one POST action. Always resolves to `{ status, body }` so HTTP
 * handlers can reply verbatim; never throws.
 */
export async function handleAgentClientAction(input, options = {}) {
  try {
    const action = String(input?.action ?? '').trim().toLowerCase()
    const rawProvider = input?.provider ?? input?.id ?? ''
    const env = options.env ?? process.env
    const platform = options.platform ?? process.platform
    const arch = options.arch ?? process.arch
    const statusOptions = { ...options, env, platform, arch }
    if (action === 'refresh') {
      const providerId = typeof rawProvider === 'string' ? rawProvider.trim().toLowerCase() : ''
      if (providerId.length > 0) assertKnownClient(providerId)
      clearClientSystemVersionCache(providerId.length > 0 ? providerId : undefined)
      retryPendingCleanup({ env })
      cleanupStaleClientStaging({ env })
      const status = await listAgentClientsStatus({ ...statusOptions, refresh: true })
      return { status: 200, body: { ok: true, ...status } }
    }
    const providerId = typeof rawProvider === 'string' ? rawProvider.trim().toLowerCase() : String(rawProvider ?? '').trim().toLowerCase()
    const spec = assertKnownClient(providerId)
    if (action === 'cancel') {
      const job = await cancelClientJob(providerId, statusOptions)
      const status = await listAgentClientsStatus(statusOptions)
      return { status: 200, body: { ok: true, job, providers: status.providers, jobs: status.jobs } }
    }
    if (spec.installKind === 'external') {
      if (['install', 'upgrade', 'uninstall', 'takeover', 'use-system', 'use-managed'].includes(action)) {
        throw fail(400, 'EXTERNAL_PROVIDER', `${spec.name}（${providerId}）由官方 agy CLI 管理，仅支持只读状态探测，不支持 ${action}。`)
      }
      throw fail(400, 'UNKNOWN_ACTION', `未知客户端操作：${String(input?.action ?? '')}`)
    }
    const running = jobs.get(providerId)
    if (['install', 'takeover', 'upgrade', 'uninstall', 'use-system', 'use-managed'].includes(action) && running?.status === 'running') {
      throw fail(409, 'JOB_IN_PROGRESS', `${spec.name} 已有进行中的任务（${running.action}）`, { job: snapshotJob(running) })
    }
    if (action === 'install' || action === 'takeover') {
      const takeover = action === 'takeover' || input?.takeover === true
      const current = await getAgentClientStatus(providerId, statusOptions)
      if (current.managedInstalled) {
        if (takeover) {
          setSourcePreferenceValue(providerId, 'managed', env)
          await notifyMutated(providerId, action, options)
          const status = await listAgentClientsStatus(statusOptions)
          return { status: 200, body: { ok: true, alreadyInstalled: true, job: null, providers: status.providers, jobs: status.jobs } }
        }
        throw fail(409, 'ALREADY_INSTALLED', `已安装托管版本 ${current.managedVersion}，如需更新请使用 upgrade。`, { provider: providerId, managedVersion: current.managedVersion })
      }
      if (current.conflict === 'system-installed' && !takeover) {
        throw fail(409, 'SYSTEM_CONFLICT', '检测到系统已安装该客户端，请确认接管或继续使用系统安装。', { provider: providerId, systemPath: current.systemPath, systemVersion: current.systemVersion })
      }
      if (!current.platformSupported) throw fail(400, 'PLATFORM_UNSUPPORTED', current.unsupportedReason || `当前平台不支持 ${spec.name}。`, { provider: providerId })
      const job = startClientJob({ providerId, action: takeover ? 'takeover' : 'install', mode: takeover ? 'takeover' : 'install', target: 'locked', options: statusOptions })
      return { status: 202, body: { ok: true, accepted: true, job: snapshotJob(job) } }
    }
    if (action === 'upgrade') {
      const current = await getAgentClientStatus(providerId, statusOptions)
      if (!current.managedInstalled) throw fail(409, 'NOT_INSTALLED', `尚未安装 ${spec.name} 的托管版本，请先执行 install。`, { provider: providerId })
      const target = input?.target === undefined ? 'locked' : String(input.target).trim().toLowerCase()
      if (target !== 'locked' && target !== 'latest') throw fail(400, 'INVALID_TARGET', `upgrade 的 target 只能是 locked 或 latest，收到：${String(input?.target)}`)
      if (target === 'latest' && spec.distribution !== 'npm') throw fail(400, 'TARGET_UNSUPPORTED', `${spec.name} 的二进制分发包仅支持锁定版本 ${current.lockedVersion}，不支持 target: latest。`)
      if (target === 'locked' && current.managedVersion === current.lockedVersion) {
        const status = await listAgentClientsStatus(statusOptions)
        return { status: 200, body: { ok: true, upToDate: true, job: null, providers: status.providers, jobs: status.jobs } }
      }
      const job = startClientJob({ providerId, action: 'upgrade', mode: 'upgrade', target, options: statusOptions })
      return { status: 202, body: { ok: true, accepted: true, job: snapshotJob(job) } }
    }
    if (action === 'uninstall') {
      const result = await uninstallManagedClient(providerId, { env, preference: 'auto' })
      await notifyMutated(providerId, 'uninstall', options)
      const status = await listAgentClientsStatus(statusOptions)
      return { status: 200, body: { ok: true, pendingCleanup: result.pendingCleanup, pendingCleanupSlots: result.pendingCleanupSlots, job: null, providers: status.providers, jobs: status.jobs } }
    }
    if (action === 'use-system') {
      let result = { pendingCleanup: false, pendingCleanupSlots: [] }
      if (input?.uninstallManaged === true) {
        result = await uninstallManagedClient(providerId, { env, preference: 'system' })
      } else {
        setSourcePreferenceValue(providerId, 'system', env)
        const state = loadClientState(env).providers[providerId]
        result = { pendingCleanup: state?.pendingCleanup === true, pendingCleanupSlots: state?.pendingCleanupSlots ?? [] }
      }
      await notifyMutated(providerId, 'use-system', options)
      const status = await listAgentClientsStatus(statusOptions)
      return { status: 200, body: { ok: true, pendingCleanup: result.pendingCleanup, pendingCleanupSlots: result.pendingCleanupSlots, job: null, providers: status.providers, jobs: status.jobs } }
    }
    if (action === 'use-managed') {
      const current = await getAgentClientStatus(providerId, statusOptions)
      if (!current.managedInstalled) throw fail(409, 'NOT_INSTALLED', `尚未安装 ${spec.name} 的托管版本，无法切换到托管版本。`, { provider: providerId })
      setSourcePreferenceValue(providerId, 'managed', env)
      await notifyMutated(providerId, 'use-managed', options)
      const status = await listAgentClientsStatus(statusOptions)
      return { status: 200, body: { ok: true, job: null, providers: status.providers, jobs: status.jobs } }
    }
    throw fail(400, 'UNKNOWN_ACTION', `未知客户端操作：${String(input?.action ?? '')}`)
  } catch (error) {
    if (error instanceof AgentClientError) {
      return { status: error.status ?? 400, body: { ok: false, code: error.code ?? 'AGENT_CLIENT_ERROR', error: error.message, ...(error.details ?? {}) } }
    }
    return { status: 500, body: { ok: false, code: 'INTERNAL_ERROR', error: String(error?.message ?? error).slice(0, 600) } }
  }
}
