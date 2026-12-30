using System; using System.Diagnostics; using System.Text;
class P { static int Main(string[] args) {
  var info = new ProcessStartInfo(Environment.GetEnvironmentVariable("FAKE_AGY_NODE"), "\"" + Environment.GetEnvironmentVariable("FAKE_AGY_SCRIPT") + "\" " + String.Join(" ", args));
  info.UseShellExecute = false; info.RedirectStandardInput = false; info.RedirectStandardOutput = false; info.RedirectStandardError = false;
  using (var p = Process.Start(info)) { p.WaitForExit(); return p.ExitCode; }
} }
