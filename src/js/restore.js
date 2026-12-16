const { execFile } = require("child_process");
const fs = require("fs/promises");
const path = require("path");
const { setTimeout: wait } = require("timers/promises");
const { promisify } = require("util");
const { fileIdentity, withFileLock } = require("./trash");

// Use the Windows Shell's own Restore verb. Paths are data, never PowerShell source.
const recycleBin = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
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
  const powershell = path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  try {
    const { stdout } = await promisify(execFile)(powershell,
      ["-NoProfile", "-NonInteractive", "-STA", "-Command", recycleBin],
      {
        env: { ...process.env, SEEIT_TARGET: target, SEEIT_RECYCLED: recycled },
        windowsHide: true,
        timeout: 30000,
        signal,
      }
    );
    return stdout.split(/\r?\n/).filter(Boolean);
  } catch (error) {
    signal?.throwIfAborted();
    throw new Error("Windows could not access the Recycle Bin. Check it manually.", { cause: error });
  }
}

async function inspect(file) {
  try {
    return await fs.lstat(file, { bigint: true });
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function restoreMedia({ target, identity }, items = shellItems, signal) {
  return withFileLock(target, async () => {
    signal?.throwIfAborted();
    if (await inspect(target)) throw new Error("A file already exists at the original location.");
    const matches = [];
    for (const candidate of await items(target, "", signal)) {
      signal?.throwIfAborted();
      const entry = await inspect(candidate);
      // Moving a file changes ctime, but preserves its volume, file ID and content metadata.
      if (entry?.isFile() && entry.ino !== 0n && fileIdentity(entry) === identity) {
        matches.push(candidate);
      }
    }
    if (matches.length !== 1) {
      throw new Error("Could not identify the exact file in the Recycle Bin.");
    }
    if (await inspect(target)) throw new Error("The original location is now occupied.");
    signal?.throwIfAborted();
    // Once handed to Explorer, finish verifying the move even if the viewer reloads.
    await items(target, matches[0]);
    for (let attempt = 0; attempt < 50; attempt++) {
      const restored = await inspect(target);
      if (restored?.isFile() && fileIdentity(restored) === identity) return path.basename(target);
      if (restored) break;
      await wait(100);
    }
    throw new Error("Could not verify the restored file. Check the Recycle Bin.");
  });
}

module.exports = restoreMedia;
