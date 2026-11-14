'use strict';

// OS keychain only. Linux uses libsecret (secret-tool). Windows uses
// Credential Manager through PowerShell. The secret is stdin, never an
// argument. There is no plaintext file fallback.

const { spawn } = require('child_process');

const SERVICE = 'chasterstrike-companion';

function windowsScript(action, service, account) {
  const target = `${service}:${account}`.replace(/'/g, "''");
  return `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class ChasterStrikeCred {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct CREDENTIAL {
    public uint Flags; public uint Type; public string TargetName; public string Comment;
    public long LastWritten; public uint CredentialBlobSize; public IntPtr CredentialBlob;
    public uint Persist; public uint AttributeCount; public IntPtr Attributes;
    public string TargetAlias; public string UserName;
  }
  [DllImport("advapi32", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool CredWrite(ref CREDENTIAL credential, uint flags);
  [DllImport("advapi32", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool CredRead(string target, uint type, uint flags, out IntPtr credential);
  [DllImport("advapi32", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool CredDelete(string target, uint type, uint flags);
  [DllImport("advapi32")]
  public static extern void CredFree(IntPtr credential);
}
"@
$target = '${target}'
if ('${action}' -eq 'delete') {
  [ChasterStrikeCred]::CredDelete($target, 1, 0) | Out-Null
  exit 0
}
if ('${action}' -eq 'load') {
  $ptr = [IntPtr]::Zero
  if (-not [ChasterStrikeCred]::CredRead($target, 1, 0, [ref]$ptr)) { exit 2 }
  $cred = [Runtime.InteropServices.Marshal]::PtrToStructure($ptr, [type][ChasterStrikeCred+CREDENTIAL])
  $bytes = New-Object byte[] $cred.CredentialBlobSize
  [Runtime.InteropServices.Marshal]::Copy($cred.CredentialBlob, $bytes, 0, $bytes.Length)
  [ChasterStrikeCred]::CredFree($ptr)
  [Console]::Out.Write([Text.Encoding]::UTF8.GetString($bytes))
  exit 0
}
$secret = [Console]::In.ReadToEnd()
$bytes = [Text.Encoding]::UTF8.GetBytes($secret)
$blob = [Runtime.InteropServices.Marshal]::AllocHGlobal($bytes.Length)
[Runtime.InteropServices.Marshal]::Copy($bytes, 0, $blob, $bytes.Length)
$cred = New-Object ChasterStrikeCred+CREDENTIAL
$cred.Type = 1
$cred.TargetName = $target
$cred.CredentialBlobSize = $bytes.Length
$cred.CredentialBlob = $blob
$cred.Persist = 2
$cred.UserName = '${account.replace(/'/g, "''")}'
$ok = [ChasterStrikeCred]::CredWrite([ref]$cred, 0)
[Runtime.InteropServices.Marshal]::FreeHGlobal($blob)
if (-not $ok) { exit 1 }
`;
}

function keychainCommand(platform, action, { service = SERVICE, account } = {}) {
  if (!account) throw new Error('A keychain account name is required.');
  if (platform === 'linux') {
    if (action === 'save') return { file: 'secret-tool', args: ['store', '--label', `${service} ${account}`, 'service', service, 'account', account], stdin: true };
    if (action === 'load') return { file: 'secret-tool', args: ['lookup', 'service', service, 'account', account], stdin: false };
    if (action === 'delete') return { file: 'secret-tool', args: ['clear', 'service', service, 'account', account], stdin: false };
  }
  if (platform === 'win32') {
    return {
      file: 'powershell.exe',
      args: ['-NoProfile', '-NonInteractive', '-Command', '-'],
      stdin: action === 'save',
      script: windowsScript(action, service, account)
    };
  }
  throw new Error('Token storage supports Windows Credential Manager and Linux libsecret (secret-tool).');
}

function runCommand(command, secret, spawnImpl = spawn) {
  return new Promise((resolve, reject) => {
    const child = spawnImpl(command.file, command.args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const out = [];
    const err = [];
    child.stdout.on('data', chunk => out.push(chunk));
    child.stderr.on('data', chunk => err.push(chunk));
    child.on('error', reject);
    child.on('close', code => {
      if (code !== 0) {
        const error = new Error(Buffer.concat(err).toString('utf8').trim() || `Keychain command failed (${code}).`);
        error.code = code;
        reject(error);
        return;
      }
      resolve(Buffer.concat(out).toString('utf8'));
    });
    if (command.script) child.stdin.write(command.script);
    if (command.stdin) child.stdin.write(String(secret ?? ''));
    child.stdin.end();
  });
}

function createKeychain({ platform = process.platform, spawnImpl, service = SERVICE } = {}) {
  return {
    async save(account, secret) {
      const command = keychainCommand(platform, 'save', { service, account });
      await runCommand(command, secret, spawnImpl);
    },
    async load(account) {
      const command = keychainCommand(platform, 'load', { service, account });
      return runCommand(command, '', spawnImpl);
    },
    async delete(account) {
      const command = keychainCommand(platform, 'delete', { service, account });
      await runCommand(command, '', spawnImpl);
    }
  };
}

module.exports = { SERVICE, createKeychain, keychainCommand, windowsScript };
