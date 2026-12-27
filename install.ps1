<#
.SYNOPSIS
    Installs the standalone OmniWarrant release on Windows. No administrator rights, no runtime, no edits outside your user account.

.DESCRIPTION
    Downloads the release archive for this computer, checks its SHA-256 and the OmniWarrant signature on it, unpacks only the
    program and its license notices, puts them in a folder of your own (default: %LOCALAPPDATA%\Programs\OmniWarrant) and adds
    that folder to your user PATH.

    Pentests need Docker Desktop with WSL 2. If Docker is missing this prints where to get it; it never downloads or installs Docker.

    An installed copy is replaced even while it runs: the running program is renamed to omniwarrant.exe.old, and OmniWarrant
    deletes it the next time it starts.

.PARAMETER Version
    The stable release to install, such as 2.1.1 (version 2 or newer).

.PARAMETER InstallDir
    An absolute folder to install into. Default: %LOCALAPPDATA%\Programs\OmniWarrant.

.PARAMETER NoPath
    Leave your PATH as it is.

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1
    (-ExecutionPolicy Bypass applies to this one command and changes no setting of the computer. A script saved from a browser
    carries a mark that the default policy refuses; Unblock-File .\install.ps1 removes the mark instead.)
#>
[CmdletBinding()]
param(
    [string]$Version = '2.1.1',
    [string]$InstallDir = '',
    [switch]$NoPath
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

# The GitHub repository whose releases this installs, written owner/name. It is empty until OmniWarrant publishes a release,
# and while it is empty the installer stops before it downloads anything.
$ReleaseRepository = ''

# The Ed25519 public keys that sign OmniWarrant releases, base64 DER, separated by spaces: the same keys as RELEASE_KEYS in
# src/shared/identity.ts (tests/identity.test.ts fails if the two differ). The checksum published beside an archive only shows
# that the download is whole, and whoever can replace the archive can replace the checksum too. The signature is what shows that
# OmniWarrant published it, so nothing is installed unless one of these keys signed it, and while the list is empty the installer
# stops before it downloads anything. Fill in the repository only together with at least one key.
$ReleaseKeys = ''

# Test vector 2 of RFC 8032 section 7.1: a public key, the one-byte message "r" and its signature. The signature check below is
# used only if it accepts this signature for "r" and refuses it for another message.
$SelftestKey = 'MCowBQYDK2VwAyEAPUAXw+hDiVqStwqnTRt+vJyYLM8uxJaMwM1V8Sr0Zgw='
$SelftestSignature = 'kqAJqfDUyrhyDoILX2QlQKKye1QWUD+Ps3YiI+vbadoIWsHkPhWZbkWPNhPQ8R2MOHsurrQwKu6wDSkWErsMAA=='

$NoticeFiles = @('LICENSE', 'THIRD_PARTY_NOTICES.md', 'BUN-LICENSE.md', 'FONT-LICENSE.txt', 'DEPENDENCY-LICENSES.txt')
$MaxArchiveBytes = 400MB
# What an update renames the running program to: the same name the program itself deletes at its next start.
$ReplacedSuffix = '.old'

# Windows PowerShell has no Ed25519, and neither has the .NET it runs on, so the check is the one of RFC 8032 section 6, written
# for System.Numerics.BigInteger and compiled by PowerShell when it is needed. It only ever sees public data (a public key, a
# message, a signature), and it is trusted only after it has passed the self-test above. It accepts a signature only when S is
# below the group order and R and the public key are valid points, as OpenSSL does.
$SignatureCheckSource = @'
using System;
using System.Numerics;
using System.Security.Cryptography;

public static class OmniWarrantEd25519
{
    private static readonly BigInteger P = BigInteger.Pow(2, 255) - 19;
    private static readonly BigInteger Q = BigInteger.Pow(2, 252) + BigInteger.Parse("27742317777372353535851937790883648493");
    private static readonly BigInteger D = Mod(BigInteger.MinusOne * 121665 * Inverse(121666));
    private static readonly BigInteger SqrtMinusOne = BigInteger.ModPow(2, (P - 1) / 4, P);
    private static readonly BigInteger[] Base = MakeBase();

    private static BigInteger Mod(BigInteger value)
    {
        BigInteger result = BigInteger.Remainder(value, P);
        return result.Sign < 0 ? result + P : result;
    }

    private static BigInteger Inverse(BigInteger value)
    {
        return BigInteger.ModPow(Mod(value), P - 2, P);
    }

    private static BigInteger FromLittleEndian(byte[] bytes)
    {
        byte[] unsigned = new byte[bytes.Length + 1];
        Array.Copy(bytes, unsigned, bytes.Length);
        return new BigInteger(unsigned);
    }

    private static BigInteger[] MakeBase()
    {
        BigInteger y = Mod(4 * Inverse(5));
        BigInteger x;
        if (!RecoverX(y, 0, out x)) throw new InvalidOperationException("The base point is not on the curve.");
        return new BigInteger[] { x, y, BigInteger.One, Mod(x * y) };
    }

    private static bool RecoverX(BigInteger y, int sign, out BigInteger x)
    {
        x = BigInteger.Zero;
        if (y >= P) return false;
        BigInteger x2 = Mod((y * y - 1) * Inverse(D * y * y + 1));
        if (x2.IsZero) return sign == 0;
        BigInteger root = BigInteger.ModPow(x2, (P + 3) / 8, P);
        if (!Mod(root * root - x2).IsZero) root = Mod(root * SqrtMinusOne);
        if (!Mod(root * root - x2).IsZero) return false;
        if ((root.IsEven ? 0 : 1) != sign) root = P - root;
        x = root;
        return true;
    }

    private static BigInteger[] Decompress(byte[] encoded)
    {
        byte[] copy = (byte[])encoded.Clone();
        int sign = (copy[31] >> 7) & 1;
        copy[31] = (byte)(copy[31] & 0x7f);
        BigInteger y = FromLittleEndian(copy);
        BigInteger x;
        if (!RecoverX(y, sign, out x)) return null;
        return new BigInteger[] { x, y, BigInteger.One, Mod(x * y) };
    }

    private static BigInteger[] Add(BigInteger[] p, BigInteger[] q)
    {
        BigInteger a = Mod((p[1] - p[0]) * (q[1] - q[0]));
        BigInteger b = Mod((p[1] + p[0]) * (q[1] + q[0]));
        BigInteger c = Mod(2 * p[3] * q[3] * D);
        BigInteger d = Mod(2 * p[2] * q[2]);
        BigInteger e = b - a, f = d - c, g = d + c, h = b + a;
        return new BigInteger[] { Mod(e * f), Mod(g * h), Mod(f * g), Mod(e * h) };
    }

    private static BigInteger[] Multiply(BigInteger scalar, BigInteger[] point)
    {
        BigInteger[] result = new BigInteger[] { BigInteger.Zero, BigInteger.One, BigInteger.One, BigInteger.Zero };
        BigInteger[] addend = point;
        while (scalar.Sign > 0)
        {
            if (!scalar.IsEven) result = Add(result, addend);
            addend = Add(addend, addend);
            scalar = scalar >> 1;
        }
        return result;
    }

    private static bool Equal(BigInteger[] p, BigInteger[] q)
    {
        if (!Mod(p[0] * q[2] - q[0] * p[2]).IsZero) return false;
        if (!Mod(p[1] * q[2] - q[1] * p[2]).IsZero) return false;
        return true;
    }

    public static bool Verify(byte[] publicKey, byte[] message, byte[] signature)
    {
        if (publicKey == null || message == null || signature == null) return false;
        if (publicKey.Length != 32 || signature.Length != 64) return false;
        BigInteger[] a = Decompress(publicKey);
        if (a == null) return false;
        byte[] encodedR = new byte[32];
        Array.Copy(signature, 0, encodedR, 0, 32);
        BigInteger[] r = Decompress(encodedR);
        if (r == null) return false;
        byte[] encodedS = new byte[32];
        Array.Copy(signature, 32, encodedS, 0, 32);
        BigInteger s = FromLittleEndian(encodedS);
        if (s >= Q) return false;
        byte[] hashed = new byte[64 + message.Length];
        Array.Copy(encodedR, 0, hashed, 0, 32);
        Array.Copy(publicKey, 0, hashed, 32, 32);
        Array.Copy(message, 0, hashed, 64, message.Length);
        BigInteger h;
        using (SHA512 sha = SHA512.Create())
        {
            h = BigInteger.Remainder(FromLittleEndian(sha.ComputeHash(hashed)), Q);
        }
        return Equal(Multiply(s, Base), Add(r, Multiply(h, a)));
    }
}
'@

function Stop-Installer([string]$Message) {
    throw "OmniWarrant: $Message"
}

# Compiles the signature check once per PowerShell session.
function Initialize-SignatureCheck {
    if ('OmniWarrantEd25519' -as [type]) { return }
    # Windows PowerShell needs to be told which assembly BigInteger is in; PowerShell 7 already knows.
    $references = @()
    if ($PSVersionTable.PSVersion.Major -lt 6) { $references = @('System.Numerics') }
    Add-Type -TypeDefinition $SignatureCheckSource -Language CSharp -ReferencedAssemblies $references
}

# The 32 bytes of an Ed25519 public key written as base64 DER (SPKI), or an error if it is anything else.
function Get-RawKey([string]$Key) {
    $der = [Convert]::FromBase64String($Key)
    $header = [byte[]](0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00)
    if ($der.Length -ne 44) { throw 'not an Ed25519 public key' }
    for ($index = 0; $index -lt $header.Length; $index++) {
        if ($der[$index] -ne $header[$index]) { throw 'not an Ed25519 public key' }
    }
    $raw = New-Object byte[] 32
    [Array]::Copy($der, 12, $raw, 0, 32)
    return , $raw
}

function Test-ReleaseKey([string]$Key) {
    try { $null = Get-RawKey $Key; return $true } catch { return $false }
}

# True when this key (base64 DER) made this signature (base64) of these bytes.
function Test-ReleaseSignature([string]$Key, [byte[]]$Message, [string]$Signature) {
    try {
        Initialize-SignatureCheck
        [byte[]]$raw = Get-RawKey $Key
        [byte[]]$bytes = [Convert]::FromBase64String($Signature)
        return [bool][OmniWarrantEd25519]::Verify($raw, $Message, $bytes)
    } catch { return $false }
}

# Whether the check built into this script can be trusted on this computer: it accepts the test vector for its message and
# refuses it for another one.
function Test-SignatureCheck {
    try {
        $ascii = [System.Text.Encoding]::ASCII
        return ((Test-ReleaseSignature $SelftestKey ($ascii.GetBytes('r')) $SelftestSignature) -and -not (Test-ReleaseSignature $SelftestKey ($ascii.GetBytes('q')) $SelftestSignature))
    } catch { return $false }
}

# What a release signature covers: the archive's name and its SHA-256, the same two lines scripts/sign-release.ts signs.
function Get-SignedMessage([string]$Archive, [string]$Sha256) {
    return , ([System.Text.Encoding]::ASCII.GetBytes("$Archive`n$Sha256`n"))
}

# Not Get-FileHash: Windows PowerShell started from a PowerShell 7 window does not find that command.
function Get-Sha256([string]$Path) {
    $stream = [System.IO.File]::OpenRead($Path)
    try {
        $sha = [System.Security.Cryptography.SHA256]::Create()
        try { return ([System.BitConverter]::ToString($sha.ComputeHash($stream)) -replace '-', '').ToLowerInvariant() }
        finally { $sha.Dispose() }
    } finally { $stream.Dispose() }
}

function Get-ReleaseFile([string]$Url, [string]$Path) {
    # A progress bar makes Windows PowerShell download many times slower.
    $ProgressPreference = 'SilentlyContinue'
    Invoke-WebRequest -Uri $Url -OutFile $Path -UseBasicParsing -MaximumRedirection 5 -TimeoutSec 600 | Out-Null
}

# The only line of a small text file, or nothing when the file is longer than a line or holds more than one.
function Read-SingleLine([string]$Path) {
    if ((Get-Item -LiteralPath $Path).Length -gt 4096) { return $null }
    $text = [System.IO.File]::ReadAllText($Path)
    $lines = @($text -split "`n")
    if ($lines.Count -eq 2 -and $lines[1] -eq '') { $lines = @($lines[0]) }
    if ($lines.Count -ne 1) { return $null }
    return $lines[0].TrimEnd("`r")
}

# Writes one member of a zip to a new file, found by its exact name. Nothing is ever unpacked to a path the archive chooses.
function Export-ZipMember([string]$Archive, [string]$Name, [string]$Destination) {
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [System.IO.Compression.ZipFile]::OpenRead($Archive)
    try {
        # Windows PowerShell's Compress-Archive writes a backslash between the folder and the file.
        $found = @($zip.Entries | Where-Object { $_.FullName.Replace('\', '/') -ceq $Name })
        if ($found.Count -ne 1) { return $false }
        $stream = $found[0].Open()
        try {
            $output = [System.IO.File]::Open($Destination, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write)
            try { $stream.CopyTo($output) } finally { $output.Dispose() }
        } finally { $stream.Dispose() }
    } finally { $zip.Dispose() }
    return ((Get-Item -LiteralPath $Destination).Length -gt 0)
}

# The PATH with this folder added, or nothing when it is already there. Entries are compared without a final backslash and
# whatever their case; the others are kept exactly as they are written, %VARIABLES% included.
function Get-MergedPath([string]$Current, [string]$Directory) {
    $wanted = $Directory.TrimEnd('\', '/')
    $entries = @()
    if ($Current) { $entries = @($Current -split ';' | Where-Object { $_ -ne '' }) }
    foreach ($entry in $entries) {
        if ($entry.Trim('"').TrimEnd('\', '/') -ieq $wanted) { return $null }
    }
    return ((@($entries) + $Directory) -join ';')
}

# Tells running programs that the environment changed, so that a terminal opened from the Start menu sees the new PATH.
function Publish-EnvironmentChange {
    try {
        if (-not ('OmniWarrantNative.Broadcast' -as [type])) {
            Add-Type -Namespace OmniWarrantNative -Name Broadcast -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll", SetLastError = true, CharSet = System.Runtime.InteropServices.CharSet.Auto)]
public static extern System.IntPtr SendMessageTimeout(System.IntPtr window, uint message, System.UIntPtr wide, string narrow, uint flags, uint timeout, out System.UIntPtr result);
'@
        }
        $result = [UIntPtr]::Zero
        $null = [OmniWarrantNative.Broadcast]::SendMessageTimeout([IntPtr]0xffff, 0x1a, [UIntPtr]::Zero, 'Environment', 2, 5000, [ref]$result)
    } catch { <# A terminal opened afterwards from the command line sees the change anyway. #> }
}

# Adds a folder to the user's PATH (or another variable of the user's, for the tests). The value is read and written as the registry
# holds it, so that an entry such as %USERPROFILE%\bin stays a variable. Returns true when it changed anything.
function Add-ToUserPath([string]$Directory, [string]$Variable = 'Path') {
    $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
    if ($null -eq $key) { throw 'The user environment could not be opened.' }
    try {
        $current = [string]$key.GetValue($Variable, '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
        $merged = Get-MergedPath $current $Directory
        if ($null -eq $merged) { return $false }
        $key.SetValue($Variable, $merged, [Microsoft.Win32.RegistryValueKind]::ExpandString)
    } finally { $key.Dispose() }
    Publish-EnvironmentChange
    return $true
}

# Docker Desktop or a docker command anywhere this program can see.
function Test-DockerPresent {
    if (Get-Command docker -ErrorAction SilentlyContinue) { return $true }
    foreach ($base in @($env:ProgramFiles, $env:ProgramW6432)) {
        if ($base -and (Test-Path -LiteralPath ([System.IO.Path]::Combine($base, 'Docker', 'Docker', 'Docker Desktop.exe')))) { return $true }
    }
    return $false
}

# Puts the new program in place. A program that is running cannot be overwritten or deleted on Windows, but it can be renamed:
# the old one is renamed aside, the new one takes its name, and the old one is deleted now if it can be, or by OmniWarrant at its
# next start. If the new one cannot be put in place, the old one is put back.
function Install-Program([string]$Source, [string]$Destination) {
    $staged = "$Destination.$([guid]::NewGuid().ToString('N')).tmp"
    Copy-Item -LiteralPath $Source -Destination $staged
    try {
        $aside = "$Destination$ReplacedSuffix"
        if (Test-Path -LiteralPath $Destination) {
            Remove-Item -LiteralPath $aside -Force -ErrorAction SilentlyContinue
            try { Move-Item -LiteralPath $Destination -Destination $aside -Force }
            catch { Stop-Installer 'The installed omniwarrant.exe could not be replaced. Close the OmniWarrant windows and terminals that use it, then run this installer again.' }
            try { Move-Item -LiteralPath $staged -Destination $Destination }
            catch {
                Move-Item -LiteralPath $aside -Destination $Destination -Force -ErrorAction SilentlyContinue
                Stop-Installer 'omniwarrant.exe could not be put in place, so the one that was installed was kept.'
            }
            Remove-Item -LiteralPath $aside -Force -ErrorAction SilentlyContinue
        } else {
            Move-Item -LiteralPath $staged -Destination $Destination
        }
    } finally { Remove-Item -LiteralPath $staged -Force -ErrorAction SilentlyContinue }
}

function Install-OmniWarrant {
    $release = $Version.TrimStart('v')
    if (-not $ReleaseRepository) {
        Stop-Installer 'No release has been published yet, so there is nothing to install and nothing was downloaded. To run OmniWarrant today, use a copy of the source (see Development in the README).'
    }
    # A release is installed only when one of these keys signed it, so without a usable key nothing is downloaded.
    $keys = @($ReleaseKeys.Split(@(' '), [StringSplitOptions]::RemoveEmptyEntries))
    if ($keys.Count -eq 0) {
        Stop-Installer 'This installer has no OmniWarrant release signing key, so it could not check a download, and nothing was downloaded. To run OmniWarrant today, use a copy of the source (see Development in the README).'
    }
    foreach ($key in $keys) {
        if (-not (Test-ReleaseKey $key)) { Stop-Installer 'The release signing key built into this installer is not an Ed25519 public key, and nothing was downloaded.' }
    }
    # Release names become URL and archive path components; accept stable v2+ only.
    if ($release -cnotmatch '^(?:[2-9]|[1-9][0-9]+)\.[0-9]+\.[0-9]+\z') {
        Stop-Installer 'Use a stable version such as 2.1.1 (v2 or newer).'
    }
    $directory = $InstallDir
    if (-not $directory) {
        if (-not $env:LOCALAPPDATA) { Stop-Installer 'This installer is for Windows. On macOS and Linux use install.sh.' }
        $directory = [System.IO.Path]::Combine($env:LOCALAPPDATA, 'Programs', 'OmniWarrant')
    }
    if (-not [System.IO.Path]::IsPathRooted($directory)) { Stop-Installer '-InstallDir must be an absolute path' }
    $directory = [System.IO.Path]::GetFullPath($directory)
    $processor = $env:PROCESSOR_ARCHITEW6432
    if (-not $processor) { $processor = $env:PROCESSOR_ARCHITECTURE }
    if (-not $processor) { Stop-Installer 'This installer is for Windows. On macOS and Linux use install.sh.' }
    switch -Regex ($processor) {
        '^(AMD64|x86_64)$' { $arch = 'x64' }
        '^ARM64$' { $arch = 'arm64' }
        default { Stop-Installer 'Unsupported processor. Supported architectures: ARM64 and x64.' }
    }
    # Find out before anything is downloaded whether this computer can check the signature.
    if (-not (Test-SignatureCheck)) {
        Stop-Installer 'The signature check built into this installer does not work on this computer (it failed its self-test), and OmniWarrant installs only a release whose signature it has checked, so nothing was downloaded.'
    }
    $name = "omniwarrant-$release-windows-$arch"
    $archive = "$name.zip"
    $base = "https://github.com/$ReleaseRepository/releases/download/v$release"
    try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch { <# The system's own choice stands. #> }
    $work = [System.IO.Path]::Combine([System.IO.Path]::GetTempPath(), "omniwarrant-install-$([guid]::NewGuid().ToString('N'))")
    $null = New-Item -ItemType Directory -Path $work
    try {
        Write-Host "Downloading OmniWarrant $release for windows-$arch..."
        try { Get-ReleaseFile "$base/$archive" (Join-Path $work $archive) }
        catch { Stop-Installer "Could not download v$release for windows-$arch. Check your connection and that this version is published at https://github.com/$ReleaseRepository/releases. Draft releases are not installable." }
        if ((Get-Item -LiteralPath (Join-Path $work $archive)).Length -gt $MaxArchiveBytes) { Stop-Installer 'The release download is larger than expected; nothing was installed.' }
        try { Get-ReleaseFile "$base/$archive.sha256" (Join-Path $work 'checksum') }
        catch { Stop-Installer 'Could not download the release checksum; nothing was installed.' }
        $line = Read-SingleLine (Join-Path $work 'checksum')
        if (($null -eq $line) -or ($line -cnotmatch '^([0-9a-f]{64})[ \t]+(\S+)$')) { Stop-Installer 'Invalid release checksum file; nothing was installed.' }
        if ($Matches[2] -cne $archive) { Stop-Installer 'Invalid release checksum file; nothing was installed.' }
        $expected = $Matches[1]
        $actual = Get-Sha256 (Join-Path $work $archive)
        if ($actual -cne $expected) { Stop-Installer 'Checksum mismatch; nothing was installed.' }
        # The checksum came from the same place as the archive, so it only catches a damaged download. The signature is what shows
        # that OmniWarrant published the archive: it covers the archive's name and SHA-256, and nothing is unpacked before it has been checked.
        try { Get-ReleaseFile "$base/$archive.sig" (Join-Path $work 'signature') }
        catch { Stop-Installer "This release has no OmniWarrant signature ($archive.sig could not be downloaded), so nothing was installed. A release that is not signed is never installed." }
        $signature = Read-SingleLine (Join-Path $work 'signature')
        if (($null -eq $signature) -or ($signature -cnotmatch '^[A-Za-z0-9+/]{86}==\z')) { Stop-Installer 'Invalid release signature file; nothing was installed.' }
        $message = Get-SignedMessage $archive $actual
        $signed = $false
        foreach ($key in $keys) {
            if (Test-ReleaseSignature $key $message $signature) { $signed = $true; break }
        }
        if (-not $signed) { Stop-Installer 'The download is not signed by OmniWarrant, so nothing was installed.' }
        Write-Host "Checked the SHA-256 and the OmniWarrant signature of $archive."
        # Only known members are read out of the archive, by their exact names.
        if (-not (Export-ZipMember (Join-Path $work $archive) "$name/omniwarrant.exe" (Join-Path $work 'omniwarrant.exe'))) { Stop-Installer 'The release archive is missing the executable.' }
        foreach ($notice in $NoticeFiles) {
            if (-not (Export-ZipMember (Join-Path $work $archive) "$name/$notice" (Join-Path $work $notice))) { Stop-Installer "The release archive is missing $notice." }
        }
        $null = New-Item -ItemType Directory -Force -Path $directory
        $program = Join-Path $directory 'omniwarrant.exe'
        if (Test-Path -LiteralPath $program -PathType Container) { Stop-Installer 'The destination omniwarrant.exe is a directory.' }
        $licenses = Join-Path $directory 'omniwarrant-licenses'
        if (Test-Path -LiteralPath $licenses) {
            if ((Get-Item -LiteralPath $licenses -Force).Attributes -band [System.IO.FileAttributes]::ReparsePoint) { Stop-Installer 'The license directory must not be a link.' }
        } else { $null = New-Item -ItemType Directory -Path $licenses }
        foreach ($notice in $NoticeFiles) {
            if (Test-Path -LiteralPath (Join-Path $licenses $notice) -PathType Container) { Stop-Installer 'A license destination is a directory.' }
            Copy-Item -LiteralPath (Join-Path $work $notice) -Destination (Join-Path $licenses $notice) -Force
        }
        Install-Program (Join-Path $work 'omniwarrant.exe') $program
    } finally { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue }
    Write-Host "Installed OmniWarrant $release to $program"
    $changed = $false
    if (-not $NoPath) {
        $changed = Add-ToUserPath $directory
        $listed = @($env:Path -split ';' | Where-Object { $_.TrimEnd('\', '/') -ieq $directory.TrimEnd('\', '/') })
        if ($listed.Count -eq 0) { $env:Path = "$env:Path;$directory" }
    }
    if ($NoPath) { Write-Host "Add this folder to your PATH to run it by name: $directory" }
    elseif ($changed) { Write-Host "Added $directory to your user PATH. Open a new terminal window, then run: omniwarrant" }
    else { Write-Host 'Run: omniwarrant' }
    Write-Host 'License notices are in omniwarrant-licenses beside the executable.'
    Write-Host 'If upgrading, run: omniwarrant dashboard stop, then omniwarrant, to use the new version.'
    if (-not (Test-DockerPresent)) {
        Write-Host ''
        Write-Host 'Pentests run in a Docker sandbox, and Docker is not installed.'
        Write-Host 'Get Docker Desktop (with WSL 2) when you want to run one: https://docs.docker.com/desktop/setup/install/windows-install/'
    }
}

# Dot-sourcing this file (. .\install.ps1) only defines the functions above.
if ($MyInvocation.InvocationName -ne '.') {
    $ranAsFile = $false
    try { $ranAsFile = [bool]$MyInvocation.MyCommand.Path } catch { <# Run from a pipe: there is no file. #> }
    try { Install-OmniWarrant }
    catch {
        $problem = $_.Exception.Message
        if ($problem -notlike 'OmniWarrant:*') { $problem = "OmniWarrant: $problem" }
        [Console]::Error.WriteLine($problem)
        # A file run by its name or with -File ends with the failure as its exit code; a script run from a pipe must not close the window.
        if ($ranAsFile) { exit 1 }
    }
}
