const { execFile } = require("child_process");
const fs = require("fs/promises");
const path = require("path");
const { promisify } = require("util");

// Paths are data, never PowerShell source.
async function runShell(script, env, signal) {
  const powershell = path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const setup = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
`;
  try {
    const { stdout } = await promisify(execFile)(powershell,
      ["-NoProfile", "-NonInteractive", "-STA", "-Command", setup + script],
      { env: { ...process.env, ...env }, windowsHide: true, timeout: 30000, signal }
    );
    return stdout;
  } catch (error) {
    signal?.throwIfAborted();
    throw new Error("Windows could not access the Recycle Bin. Check it manually.", { cause: error });
  }
}

const queryBin = `
Add-Type -Namespace Seeit -Name Shell -MemberDefinition '
[StructLayout(LayoutKind.Sequential)]
public struct BinInfo {
    public uint size;
    public long bytes, items;
}
[DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
public static extern int SHQueryRecycleBinW(string root, ref BinInfo info);
'
$info = [Seeit.Shell+BinInfo]::new()
$info.size = [Runtime.InteropServices.Marshal]::SizeOf($info)
$hr = [Seeit.Shell]::SHQueryRecycleBinW($env:SEEIT_ROOT, [ref]$info)
[Console]::WriteLine($hr.ToString('X8'))
`;

async function isUnavailable(target, signal, query = runShell) {
  const root = path.win32.parse(target).root;
  if (!/^[a-z]:\\$/i.test(root)) return false;
  const status = (await query(queryBin, { SEEIT_ROOT: root }, signal)).trim();
  if (status === "00000000") return false;
  if (status !== "80004005") throw new Error(`Could not check the Recycle Bin on ${root} (status: ${status}).`);

  // E_FAIL is generic. Require a missing bin, not an existing or inaccessible one.
  try {
    await fs.lstat(path.win32.join(root, "$Recycle.Bin"));
    return false;
  } catch (error) {
    if (error.code === "ENOENT") return true;
    throw error;
  }
}

const recycleBin = `
$bin = (New-Object -ComObject Shell.Application).NameSpace(10)
$target = $env:SEEIT_TARGET
$folder = [IO.Path]::GetDirectoryName($target)
$name = [IO.Path]::GetFileName($target)
$stem = [IO.Path]::GetFileNameWithoutExtension($target)
foreach ($item in $bin.Items()) {
  if ($item.Name -ne $name -and $item.Name -ne $stem) { continue }
  if ($bin.GetDetailsOf($item, 1) -ne $folder) { continue }
  if (!$env:SEEIT_RECYCLED) {
    [Console]::WriteLine($item.Path)
  } elseif ($item.Path -eq $env:SEEIT_RECYCLED) {
    if (Test-Path -LiteralPath $target) { throw 'The destination already exists.' }
    $item.InvokeVerb('undelete')
    return
  }
}
if ($env:SEEIT_RECYCLED) { throw 'The Recycle Bin entry is no longer available.' }
`;

async function shellItems(target, recycled = "", signal) {
  const stdout = await runShell(recycleBin, { SEEIT_TARGET: target, SEEIT_RECYCLED: recycled }, signal);
  return stdout.split(/\r?\n/).filter(Boolean);
}

module.exports = { isUnavailable, shellItems };
