// Provider name ordering and search helpers. Pure by design: Node imports this
// module directly (see tests/unit/phase5-client-test.mjs) without a DOM.

/** Case-insensitive display-name order shared by every provider list. */
export const PROVIDER_NAME_COLLATOR = new Intl.Collator('zh-CN', { sensitivity: 'base', numeric: true })

export const LATIN_NAME_COLLATOR = new Intl.Collator('en', { sensitivity: 'base', numeric: true })

/** Pinyin initial anchors let Chinese names join the same A–Z groups as Latin names. */
export const PINYIN_INITIAL_ANCHORS: ReadonlyArray<readonly [string, string]> = [
	['a', '阿'], ['b', '八'], ['c', '擦'], ['d', '搭'], ['e', '蛾'], ['f', '发'],
	['g', '噶'], ['h', '哈'], ['j', '击'], ['k', '喀'], ['l', '垃'], ['m', '妈'],
	['n', '拿'], ['o', '哦'], ['p', '趴'], ['q', '七'], ['r', '然'], ['s', '撒'],
	['t', '他'], ['w', '挖'], ['x', '夕'], ['y', '压'], ['z', '匝'],
]

/** Upper bound of the first-character lookup cache; the oldest key is evicted first. */
export const PINYIN_INITIAL_CACHE_MAX = 512
export const PINYIN_INITIAL_CACHE = new Map<string, string>()

/** Test hook: clear the memoized initial lookups. */
export function resetPinyinCache(): void {
	PINYIN_INITIAL_CACHE.clear()
}

/** Exposed for tests that assert eviction order and capacity. */
export function pinyinCacheSize(): number {
	return PINYIN_INITIAL_CACHE.size
}

export interface ProviderNameLike {
	id?: unknown
	name?: unknown
}

export interface ProviderSortKey {
	initial: string
	chinese: boolean
	text: string
}

export function providerSortName(provider: ProviderNameLike | null | undefined): string {
	const name = typeof provider?.name === 'string' ? provider.name.trim() : ''
	const id = typeof provider?.id === 'string' ? provider.id : ''
	return name.length > 0 ? name : id
}

export function pinyinInitial(character: string): string {
	const cached = PINYIN_INITIAL_CACHE.get(character)
	if (cached !== undefined) return cached
	let initial = '{'
	for (const [letter, anchor] of PINYIN_INITIAL_ANCHORS) {
		if (PROVIDER_NAME_COLLATOR.compare(anchor, character) > 0) break
		initial = letter
	}
	if (PINYIN_INITIAL_CACHE.size >= PINYIN_INITIAL_CACHE_MAX) {
		PINYIN_INITIAL_CACHE.delete(PINYIN_INITIAL_CACHE.keys().next().value as string)
	}
	PINYIN_INITIAL_CACHE.set(character, initial)
	return initial
}

export function providerSortKey(provider: ProviderNameLike | null | undefined): ProviderSortKey {
	const text = providerSortName(provider)
	for (const character of text) {
		if (/[A-Za-z]/.test(character)) return { initial: character.toLowerCase(), chinese: false, text }
		if (/[0-9]/.test(character)) return { initial: '0', chinese: false, text }
		if (/\p{Script=Han}/u.test(character)) return { initial: pinyinInitial(character), chinese: true, text }
	}
	return { initial: '{', chinese: false, text }
}

export function compareProviderNames(a: ProviderNameLike | null | undefined, b: ProviderNameLike | null | undefined): number {
	const left = providerSortKey(a)
	const right = providerSortKey(b)
	if (left.initial !== right.initial) return left.initial < right.initial ? -1 : 1
	if (left.chinese !== right.chinese) return left.chinese ? 1 : -1
	const collator = left.chinese ? PROVIDER_NAME_COLLATOR : LATIN_NAME_COLLATOR
	return collator.compare(left.text, right.text)
		|| LATIN_NAME_COLLATOR.compare(String(a?.id ?? ''), String(b?.id ?? ''))
}

/**
 * Lower-case haystack for the provider filter: id, display name and raw name.
 * The ProviderAccountsSection search box matches against this blob.
 */
export function providerSearchBlob(provider: ProviderNameLike | null | undefined): string {
	const id = typeof provider?.id === 'string' ? provider.id : ''
	const name = typeof provider?.name === 'string' ? provider.name : ''
	return [id, name, providerSortName(provider)].filter((part: any) => part.length > 0).join(' ').toLowerCase()
}
