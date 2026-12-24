# AppWeaver Automated Windows Installer (PowerShell)
# Usage:
#   irm https://getappweaver.com/install.ps1 | iex
# Optional FIPS (Android Companion mesh), Claude Code, and Codex are offered
# interactively when they are not already installed. Automation overrides:
# APPWEAVER_WITH_FIPS=1/0, APPWEAVER_WITH_CLAUDE_ACP=1/0, and
# APPWEAVER_WITH_CODEX_ACP=1/0 (install/skip without asking).

function Install-AppWeaver {
    $ErrorActionPreference = 'Stop'

    $TargetDir = if ($env:APPWEAVER_DIR) { $env:APPWEAVER_DIR } else { "appweaver" }
    $SkipDeps = if ($env:APPWEAVER_SKIP_DEPS) { $env:APPWEAVER_SKIP_DEPS } else { "0" }
    $NoStart = if ($env:APPWEAVER_NO_START) { $env:APPWEAVER_NO_START } else { "0" }
    $WithFipsOverride = if ($env:APPWEAVER_WITH_FIPS) { $env:APPWEAVER_WITH_FIPS } else { "" }
    $WithClaudeAcpOverride = if ($env:APPWEAVER_WITH_CLAUDE_ACP) { $env:APPWEAVER_WITH_CLAUDE_ACP } else { "" }
    $WithCodexAcpOverride = $env:APPWEAVER_WITH_CODEX_ACP

    # Refresh session PATH from Machine and User environment variables
    function Refresh-SessionPath {
        $machinePath = [Environment]::GetEnvironmentVariable("Path", "Machine")
        $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
        $env:Path = "$userPath;$machinePath"

        if (Test-Path "$HOME\.bun\bin") {
            $env:Path = "$HOME\.bun\bin;$env:Path"
        }
        if (Test-Path "$HOME\.local\bin") {
            $env:Path = "$HOME\.local\bin;$env:Path"
        }
        if ($env:LOCALAPPDATA -and (Test-Path "$env:LOCALAPPDATA\Programs\ngit")) {
            $env:Path = "$env:LOCALAPPDATA\Programs\ngit;$env:Path"
        }
        if ($env:ProgramFiles -and (Test-Path "$env:ProgramFiles\Git\cmd")) {
            $env:Path = "$env:ProgramFiles\Git\cmd;$env:Path"
        }
        if ($env:ProgramFiles -and (Test-Path "$env:ProgramFiles\fips")) {
            $env:Path = "$env:ProgramFiles\fips;$env:Path"
        }
        if ($env:ProgramFiles -and (Test-Path "$env:ProgramFiles\nodejs")) {
            $env:Path = "$env:ProgramFiles\nodejs;$env:Path"
        }
        if ($env:APPDATA -and (Test-Path "$env:APPDATA\npm")) {
            $env:Path = "$env:APPDATA\npm;$env:Path"
        }
    }

    function Find-InstalledCommand {
        param([string[]]$BinaryNames)

        foreach ($binary in $BinaryNames) {
            $command = Get-Command -Name "$binary.exe", "$binary.cmd" -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
            if ($command) { return $command.Source }
            if ($env:APPDATA -and (Test-Path -LiteralPath "$env:APPDATA\npm\$binary.cmd" -PathType Leaf)) {
                return "$env:APPDATA\npm\$binary.cmd"
            }
        }
        return $null
    }

    function Get-NpmCmd {
        $npm = Get-Command npm.cmd -CommandType Application -ErrorAction SilentlyContinue
        if ($npm) { return $npm.Source }
        if ($env:ProgramFiles -and (Test-Path -LiteralPath "$env:ProgramFiles\nodejs\npm.cmd" -PathType Leaf)) {
            return "$env:ProgramFiles\nodejs\npm.cmd"
        }
        return $null
    }

    function Install-OptionalAcp {
        param(
            [string]$Title,
            [System.Collections.Specialized.OrderedDictionary]$Components,
            [string]$OverrideName,
            [string]$OverrideValue,
            [string]$NextSteps
        )

        Write-Host "==> Checking $Title CLI and ACP adapter..." -ForegroundColor Cyan
        $status = @{}
        $missing = @()
        foreach ($name in $Components.Keys) {
            if (Find-InstalledCommand -BinaryNames ($Components[$name].Commands)) {
                $status[$name] = 'already installed'
            } else {
                $missing += $name
            }
        }

        $wantInstall = $false
        $skipReason = 'not requested'
        if ($SkipDeps -eq '1' -or $OverrideValue -eq '0') {
            $skipReason = if ($SkipDeps -eq '1') { 'skipped (APPWEAVER_SKIP_DEPS=1)' } else { "skipped ($OverrideName=0)" }
        } elseif ($OverrideValue -eq '1') {
            $wantInstall = $true
        } elseif ($missing.Count -gt 0) {
            if ([Console]::IsInputRedirected) {
                Write-Host "  ! Non-interactive session: set $OverrideName=1 to install $Title automatically." -ForegroundColor Yellow
                $skipReason = 'not requested (non-interactive)'
            } else {
                $answer = Read-Host "Install missing $Title components ($($missing -join ', '))? [y/N]"
                $wantInstall = $answer -match '^\s*(y|yes)\s*$'
            }
        }

        $npm = $null
        if ($wantInstall -and $missing.Count -gt 0) {
            try {
                $npm = Get-NpmCmd
                if (-not $npm -or -not (Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue)) {
                    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
                        throw 'winget was not found. Install Node.js LTS from https://nodejs.org and rerun this script.'
                    }
                    Write-Host '==> Installing Node.js LTS runtime via winget...' -ForegroundColor Cyan
                    winget install --id OpenJS.NodeJS.LTS -e --source winget --accept-package-agreements --accept-source-agreements --silent | Out-Host
                    if ($LASTEXITCODE -ne 0) {
                        throw "winget exited with code $LASTEXITCODE while installing Node.js."
                    }
                    Refresh-SessionPath
                    $npm = Get-NpmCmd
                }
                if (-not $npm) { throw 'npm.cmd was not found after Node.js installation.' }

                # In Windows npm's global prefix is also its shim directory.
                $prefix = & $npm prefix -g
                if ($LASTEXITCODE -eq 0 -and $prefix -is [string] -and [IO.Path]::IsPathRooted($prefix) -and ($env:Path -split ';') -notcontains $prefix) {
                    $env:Path += ";$prefix"
                }
            } catch {
                Write-Host "  ! $Title setup could not prepare Node.js/npm: $_" -ForegroundColor Yellow
                $npm = $null
            }
        }

        foreach ($name in $missing) {
            if (-not $wantInstall) {
                $status[$name] = $skipReason
                continue
            }
            $component = $Components[$name]
            if (Find-InstalledCommand -BinaryNames $component.Commands) {
                $status[$name] = 'already installed'
                continue
            }
            $package = $component.Package
            try {
                if (-not $npm) { throw 'Node.js/npm is unavailable.' }
                # PowerShell may block npm.ps1; use npm.cmd explicitly.
                Write-Host "==> Installing $Title $name ($package)..." -ForegroundColor Cyan
                & $npm install -g $package | Out-Host
                if ($LASTEXITCODE -ne 0) { throw "npm.cmd install exited with code $LASTEXITCODE." }

                if (-not (Find-InstalledCommand -BinaryNames $component.Commands)) {
                    throw "npm reported success, but the $Title $name command was not found."
                }
                $status[$name] = 'installed'
            } catch {
                Write-Host "  ! $Title $name setup did not complete: $_" -ForegroundColor Yellow
                Write-Host "    With Node.js LTS installed, run: npm.cmd install -g $package" -ForegroundColor Yellow
                $status[$name] = 'failed (see manual steps above)'
            }
        }

        if ($status['ACP'] -in @('installed', 'already installed')) {
            Write-Host "    $NextSteps" -ForegroundColor DarkGray
        }
        return "CLI: $($status['CLI']); ACP: $($status['ACP'])"
    }

    # Detect an existing FIPS installation (service and/or fipsctl binary).
    function Test-FipsInstalled {
        $svc = Get-Service -Name fips -ErrorAction SilentlyContinue
        $fipsctlPath = if ($env:ProgramFiles) { "$env:ProgramFiles\fips\fipsctl.exe" } else { "" }
        $binInstalled = $false
        if ($fipsctlPath -and (Test-Path -LiteralPath $fipsctlPath)) {
            $binInstalled = $true
        } elseif (Get-Command fipsctl -ErrorAction SilentlyContinue) {
            $binInstalled = $true
        }
        return [pscustomobject]@{
            Service = ($null -ne $svc)
            Binary = [bool]$binInstalled
            ServiceStatus = if ($svc) { "$($svc.Status)" } else { "" }
        }
    }

    # Best-effort FIPS status (non-elevated, via the fipsctl control socket).
    function Get-FipsStatusInfo {
        $fipsctlExe = $null
        if ($env:ProgramFiles -and (Test-Path -LiteralPath "$env:ProgramFiles\fips\fipsctl.exe")) {
            $fipsctlExe = "$env:ProgramFiles\fips\fipsctl.exe"
        } else {
            $cmd = Get-Command fipsctl -ErrorAction SilentlyContinue
            if ($cmd) { $fipsctlExe = $cmd.Source }
        }
        if (-not $fipsctlExe) { return $null }
        try {
            $raw = & $fipsctlExe show status 2>$null
            if ($LASTEXITCODE -ne 0 -or -not $raw) { return $null }
            return (($raw -join "`n") | ConvertFrom-Json)
        } catch {
            return $null
        }
    }

    # Targeted, anchor-based edits of the shipped FIPS default config:
    # persistent identity on, open Nostr rendezvous on, UDP advertise on.
    # Backs up once to `<Path>.bak`, refuses an active inline nsec, writes
    # UTF-8 without BOM, and returns whether anything changed. This function
    # is also embedded into the elevated child script (see Invoke-FipsSetup).
    function Edit-FipsConfig {
        param([string]$Path)

        if (-not (Test-Path -LiteralPath $Path)) {
            throw "FIPS config not found: $Path"
        }

        $text = [System.IO.File]::ReadAllText($Path, [System.Text.Encoding]::UTF8)
        $newline = if ($text.Contains("`r`n")) { "`r`n" } else { "`n" }
        $lines = @($text -split "`r?`n")
        $changed = $false
        $uncomment = { param([string]$Line) [regex]::Replace($Line, '#\s*', '', 1) }

        foreach ($line in $lines) {
            if ($line -match '^\s*nsec\s*:') {
                throw "Active node.identity.nsec found in $Path; refusing to edit (FIPS refuses to start with it)."
            }
        }

        $backupPath = "$Path.bak"
        if (-not (Test-Path -LiteralPath $backupPath)) {
            Copy-Item -LiteralPath $Path -Destination $backupPath
        }

        # 1) Persistent identity: `# persistent: true` -> `persistent: true`.
        $persistentCommented = @()
        $persistentActive = $false
        for ($i = 0; $i -lt $lines.Count; $i++) {
            if ($lines[$i] -match '^\s*#\s*persistent:\s*true\s*$') {
                $persistentCommented += $i
            } elseif ($lines[$i] -match '^\s*persistent:\s*true\s*$') {
                $persistentActive = $true
            }
        }
        if ($persistentCommented.Count -gt 1) {
            throw "Ambiguous '# persistent: true' anchors in $Path."
        }
        if ($persistentCommented.Count -eq 1 -and -not $persistentActive) {
            $lines[$persistentCommented[0]] = & $uncomment $lines[$persistentCommented[0]]
            $changed = $true
        }

        # 2) Rendezvous Nostr block: enable with the shipped relay defaults
        #    and an open policy (more routes to the node is better).
        $nostrCommented = @()
        $nostrActive = -1
        for ($i = 0; $i -lt $lines.Count; $i++) {
            if ($lines[$i] -match '^\s*#\s*nostr:\s*$') {
                $nostrCommented += $i
            } elseif ($lines[$i] -match '^\s*nostr:\s*$' -and $nostrActive -lt 0) {
                $nostrActive = $i
            }
        }
        if ($nostrCommented.Count -gt 1) {
            throw "Ambiguous commented rendezvous nostr anchors in $Path."
        }
        if ($nostrCommented.Count -eq 1) {
            $start = $nostrCommented[0]
            for ($i = $start; $i -lt $lines.Count; $i++) {
                $line = $lines[$i]
                if ($i -gt $start -and ($line -match '^\s*$' -or $line -match '^\s*#\s*#')) { break }
                if ($line -match '^\s*#\s*nostr:\s*$') {
                    $lines[$i] = & $uncomment $line
                    $changed = $true
                } elseif ($line -match '^\s*#\s*(enabled|policy|open_discovery_max_pending|app|advertise|advert_relays|dm_relays):') {
                    $lines[$i] = & $uncomment $line
                    $changed = $true
                } elseif ($line -match '^\s*#\s*-\s*"wss://') {
                    $lines[$i] = & $uncomment $line
                    $changed = $true
                } elseif ($i -gt $start -and $line -notmatch '^\s*#') {
                    break
                }
            }
            $policyEnd = [Math]::Min($lines.Count, $start + 16)
            for ($i = $start; $i -lt $policyEnd; $i++) {
                if ($lines[$i] -match '^\s*policy:\s*configured_only\b') {
                    $lines[$i] = $lines[$i] -replace 'policy:\s*configured_only.*$', 'policy: open'
                    $changed = $true
                }
            }
        } elseif ($nostrActive -ge 0) {
            $policyEnd = [Math]::Min($lines.Count, $nostrActive + 10)
            for ($i = $nostrActive; $i -lt $policyEnd; $i++) {
                if ($lines[$i] -match '^\s*policy:\s*configured_only\b') {
                    $lines[$i] = $lines[$i] -replace 'policy:\s*configured_only.*$', 'policy: open'
                    $changed = $true
                }
            }
        }

        # 3) UDP transport (0.0.0.0:2121): advertise on Nostr, not public.
        #    Scoped to the lines right after the UDP bind (before the first
        #    blank line) so the identical TCP comment stays untouched.
        $udpIndex = -1
        for ($i = 0; $i -lt $lines.Count; $i++) {
            if ($lines[$i] -match 'bind_addr:\s*"0\.0\.0\.0:2121"') {
                $udpIndex = $i
                break
            }
        }
        if ($udpIndex -ge 0) {
            for ($i = $udpIndex + 1; $i -lt $lines.Count; $i++) {
                $line = $lines[$i]
                if ($line -match '^\s*$') { break }
                if ($line -match '^(\s*)#\s*advertise_on_nostr\b') {
                    $lines[$i] = "$($Matches[1])advertise_on_nostr: true"
                    $changed = $true
                } elseif ($line -match '^(\s*)#\s*public:\s*false\b') {
                    $lines[$i] = "$($Matches[1])public: false"
                    $changed = $true
                }
            }
        }

        if ($changed) {
            $outText = ($lines -join $newline)
            [System.IO.File]::WriteAllText($Path, $outText, (New-Object System.Text.UTF8Encoding($false)))
        }
        return [bool]$changed
    }

    # Pre-generate the Android Companion TLS identity for the FIPS mesh IPv6.
    # AppWeaver's own generation passes the OpenSSL config via /dev/stdin,
    # which Windows OpenSSL builds cannot open; a real config file works.
    # An existing pem is never overwritten (phone pins depend on it).
    function New-FipsCompanionPem {
        param([string]$IPv6Address)

        if (-not $IPv6Address -or $IPv6Address -notmatch '^[0-9a-fA-F:]+$') {
            Write-Host "  ! Skipping companion TLS pem: no usable FIPS mesh IPv6 address." -ForegroundColor Yellow
            return
        }

        $rootDir = if ([System.IO.Path]::IsPathRooted($TargetDir)) {
            $TargetDir
        } else {
            Join-Path (Get-Location).Path $TargetDir
        }
        $pemDir = Join-Path $rootDir '.appweaver\companion-tls'
        $pemPath = Join-Path $pemDir (($IPv6Address -replace ':', '_') + '.pem')
        if (Test-Path -LiteralPath $pemPath) {
            Write-Host "  ✓ Companion TLS pem already exists for this FIPS address." -ForegroundColor Green
            return
        }

        $opensslExe = $null
        $opensslCmd = Get-Command openssl -ErrorAction SilentlyContinue
        if ($opensslCmd) {
            $opensslExe = $opensslCmd.Source
        }
        if (-not $opensslExe -and $env:ProgramFiles -and (Test-Path -LiteralPath "$env:ProgramFiles\Git\usr\bin\openssl.exe")) {
            $opensslExe = "$env:ProgramFiles\Git\usr\bin\openssl.exe"
        }
        if (-not $opensslExe) {
            Write-Host "  ! Skipping companion TLS pem: openssl not found (Git for Windows provides one)." -ForegroundColor Yellow
            return
        }

        $workDir = Join-Path $env:TEMP ("AppWeaverFipsPem-" + [guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Force -Path $workDir | Out-Null
        try {
            $cnfPath = Join-Path $workDir 'openssl.cnf'
            $cnfLines = @(
                '[req]'
                'prompt = no'
                'distinguished_name = dn'
                'x509_extensions = ext'
                '[dn]'
                'CN = AppWeaver Companion'
                '[ext]'
                "subjectAltName = IP:$IPv6Address"
            )
            [System.IO.File]::WriteAllText($cnfPath, (($cnfLines -join "`r`n") + "`r`n"), (New-Object System.Text.UTF8Encoding($false)))
            $keyPath = Join-Path $workDir 'companion.key'
            $crtPath = Join-Path $workDir 'companion.crt'
            & $opensslExe req -x509 -newkey rsa:2048 -sha256 -nodes -days 3650 -config $cnfPath -keyout $keyPath -out $crtPath 2>$null
            if ($LASTEXITCODE -ne 0) {
                throw "openssl could not generate the companion TLS identity (exit code $LASTEXITCODE)."
            }
            New-Item -ItemType Directory -Force -Path $pemDir | Out-Null
            $pemText = ([System.IO.File]::ReadAllText($keyPath)) + ([System.IO.File]::ReadAllText($crtPath))
            if (Test-Path -LiteralPath $pemPath) {
                Write-Host "  ✓ Companion TLS pem already exists for this FIPS address." -ForegroundColor Green
                return
            }
            [System.IO.File]::WriteAllText($pemPath, $pemText, (New-Object System.Text.UTF8Encoding($false)))
            & $opensslExe x509 -in $pemPath -noout -subject -dates 2>$null | Out-Null
            if ($LASTEXITCODE -ne 0) {
                Write-Host "  ! Companion TLS pem was written but could not be verified with openssl." -ForegroundColor Yellow
            } else {
                Write-Host "  ✓ Companion TLS pem generated for $IPv6Address." -ForegroundColor Green
            }
        } finally {
            Remove-Item -LiteralPath $workDir -Recurse -Force -ErrorAction SilentlyContinue
        }
    }

    # Downloads the latest FIPS release (version discovered from the GitHub
    # API, checksum-verified), stages wintun.dll, then runs the service
    # setup in a one-shot elevated child process. Existing installations are
    # reused: only missing config settings are repaired, never overwritten.
    # Returns Status/Version/IPv6/Persistent/Tun; throws on failure so the
    # caller can warn and continue the AppWeaver install.
    function Invoke-FipsSetup {
        param([bool]$AlreadyInstalled)

        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

        $freshInstall = -not $AlreadyInstalled
        $version = ''
        $stagingRoot = Join-Path $env:TEMP 'AppWeaverFips'
        $pkgDir = $null

        if ($freshInstall) {
            Write-Host "==> Downloading the latest FIPS release..." -ForegroundColor Cyan
            $headers = @{ 'User-Agent' = 'AppWeaver-Installer' }
            $release = Invoke-RestMethod -Uri 'https://api.github.com/repos/jmcorgan/fips/releases/latest' -Headers $headers
            $version = [string]$release.tag_name
            if (-not $version) { throw 'Could not determine the latest FIPS release version.' }
            $zipAsset = @($release.assets | Where-Object { $_.name -match 'windows-x86_64\.zip$' }) | Select-Object -First 1
            $sumAsset = @($release.assets | Where-Object { $_.name -eq 'checksums-windows.txt' }) | Select-Object -First 1
            if (-not $zipAsset -or -not $sumAsset) {
                throw "Latest FIPS release $version has no windows-x86_64 zip or checksums-windows.txt asset."
            }
            $stagingRoot = Join-Path $stagingRoot $version
            $pkgDir = Join-Path $stagingRoot 'fips'
            New-Item -ItemType Directory -Force -Path $pkgDir | Out-Null

            $zipPath = Join-Path $stagingRoot $zipAsset.name
            Invoke-WebRequest -UseBasicParsing -Uri $zipAsset.browser_download_url -OutFile $zipPath
            $sumPath = Join-Path $stagingRoot 'checksums-windows.txt'
            Invoke-WebRequest -UseBasicParsing -Uri $sumAsset.browser_download_url -OutFile $sumPath
            $expectedHash = $null
            foreach ($sumLine in ([System.IO.File]::ReadAllText($sumPath) -split "`r?`n")) {
                $sumParts = @($sumLine.Trim() -split '\s+' | Where-Object { $_ -ne '' })
                if ($sumParts.Count -ge 2 -and (($sumParts[1] -replace '^\*', '') -eq $zipAsset.name)) {
                    $expectedHash = $sumParts[0].ToLowerInvariant()
                }
            }
            if (-not $expectedHash) { throw "No checksum entry for $($zipAsset.name) in checksums-windows.txt." }
            $actualHash = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
            if ($actualHash -ne $expectedHash) {
                throw "FIPS zip checksum mismatch (expected $expectedHash, got $actualHash). Aborting the FIPS step."
            }
            Write-Host "  ✓ FIPS $version zip checksum verified." -ForegroundColor Green
            Expand-Archive -LiteralPath $zipPath -DestinationPath $pkgDir -Force

            $wintunDllPath = Join-Path $pkgDir 'wintun.dll'
            if (-not (Test-Path -LiteralPath $wintunDllPath)) {
                $wintunVersion = '0.14.1'
                try {
                    $wintunPage = (Invoke-WebRequest -UseBasicParsing -Uri 'https://www.wintun.net/').Content
                    $wintunMatch = [regex]::Match([string]$wintunPage, 'wintun-(\d+\.\d+\.\d+)\.zip')
                    if ($wintunMatch.Success) { $wintunVersion = $wintunMatch.Groups[1].Value }
                } catch {}
                Write-Host "==> Downloading wintun $wintunVersion (required by FIPS)..." -ForegroundColor Cyan
                $wintunZipPath = Join-Path $stagingRoot "wintun-$wintunVersion.zip"
                Invoke-WebRequest -UseBasicParsing -Uri "https://www.wintun.net/builds/wintun-$wintunVersion.zip" -OutFile $wintunZipPath
                $wintunDir = Join-Path $stagingRoot 'wintun'
                Expand-Archive -LiteralPath $wintunZipPath -DestinationPath $wintunDir -Force
                $wintunDllSrc = Join-Path $wintunDir 'wintun\bin\amd64\wintun.dll'
                if (-not (Test-Path -LiteralPath $wintunDllSrc)) {
                    throw "wintun.dll (amd64) not found in wintun-$wintunVersion.zip."
                }
                Copy-Item -LiteralPath $wintunDllSrc -Destination $wintunDllPath
                if ($wintunVersion -eq '0.14.1') {
                    $dllHash = (Get-FileHash -LiteralPath $wintunDllPath -Algorithm SHA256).Hash.ToLowerInvariant()
                    if ($dllHash -ne 'e5da8447dc2c320edc0fc52fa01885c103de8c118481f683643cacc3220dafce') {
                        Write-Host "  ! wintun.dll checksum differs from the known 0.14.1 hash; continuing anyway." -ForegroundColor Yellow
                    }
                }
                Write-Host "  ✓ wintun.dll ($wintunVersion) staged." -ForegroundColor Green
            }
        } else {
            $pkgDir = Join-Path $stagingRoot 'existing'
            New-Item -ItemType Directory -Force -Path $pkgDir | Out-Null
        }

        $fipsChildBody = @'
$ErrorActionPreference = 'Stop'
$stagingRoot = $env:APPWEAVER_FIPS_STAGING
$pkgDir = $env:APPWEAVER_FIPS_PKGDIR
$freshInstall = ($env:APPWEAVER_FIPS_FRESH -eq '1')
$logPath = Join-Path $stagingRoot 'fips-install.log'
$resultPath = Join-Path $stagingRoot 'fips-result.json'
$result = [ordered]@{
    status = 'failed'
    version = ''
    npub = ''
    ipv6 = ''
    persistent = ''
    tun = ''
    error = ''
}
Start-Transcript -Path $logPath -Force | Out-Null
try {
    $principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
    if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw 'Elevated FIPS child is not running as Administrator.'
    }

    $service = Get-Service -Name fips -ErrorAction SilentlyContinue
    if (-not $service) {
        Push-Location $pkgDir
        try {
            & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $pkgDir 'install-service.ps1')
            if ($LASTEXITCODE -ne 0) {
                throw "install-service.ps1 failed with exit code $LASTEXITCODE"
            }
        } finally {
            Pop-Location
        }
        $service = Get-Service -Name fips -ErrorAction Stop
    }

    $machineConfig = [Environment]::GetEnvironmentVariable('FIPS_CONFIG', 'Machine')
    $configPath = if ($machineConfig) { $machineConfig } else { Join-Path $env:ProgramData 'fips\fips.yaml' }
    $configChanged = Edit-FipsConfig -Path $configPath
    if ($configChanged) {
        Write-Host "FIPS config updated: $configPath (backup: $configPath.bak)"
    }

    $service = Get-Service -Name fips -ErrorAction Stop
    if ($service.Status -ne 'Running') {
        & sc.exe start fips | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "sc.exe start fips failed with exit code $LASTEXITCODE" }
    } elseif ($configChanged) {
        & sc.exe stop fips | Out-Null
        $deadline = (Get-Date).AddSeconds(30)
        do {
            Start-Sleep -Milliseconds 500
            $service.Refresh()
        } while ($service.Status -ne 'Stopped' -and (Get-Date) -lt $deadline)
        & sc.exe start fips | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "sc.exe start fips failed with exit code $LASTEXITCODE" }
    }

    $machinePath = [Environment]::GetEnvironmentVariable('Path', 'Machine')
    if ($machinePath) { $env:Path = "$env:Path;$machinePath" }
    $fipsctlExe = Join-Path $env:ProgramFiles 'fips\fipsctl.exe'
    if (-not (Test-Path -LiteralPath $fipsctlExe)) { $fipsctlExe = 'fipsctl' }
    try {
        $versionRaw = & $fipsctlExe --version 2>$null
        if ($versionRaw) { $result.version = [string](@($versionRaw)[0]) }
    } catch {}

    Start-Sleep -Seconds 2
    $statusRaw = & $fipsctlExe show status 2>$null
    if ($LASTEXITCODE -eq 0 -and $statusRaw) {
        $statusInfo = (($statusRaw -join "`n") | ConvertFrom-Json)
        $result.npub = [string]$statusInfo.npub
        $result.ipv6 = [string]$statusInfo.ipv6_addr
        $result.persistent = [string]$statusInfo.persistent
        $result.tun = [string]$statusInfo.tun_state
    }
    & $fipsctlExe show status
    & $fipsctlExe show transports

    $result.status = if ($freshInstall) { 'installed' } else { 'already' }
} catch {
    $result.error = $_.Exception.Message
    Write-Host "FIPS setup error: $($_.Exception.Message)"
} finally {
    [System.IO.File]::WriteAllText($resultPath, ($result | ConvertTo-Json), (New-Object System.Text.UTF8Encoding($false)))
    try { Stop-Transcript | Out-Null } catch {}
}
'@

        $editFnText = "function Edit-FipsConfig {`r`n" + (Get-Command Edit-FipsConfig).Definition + "`r`n}`r`n"
        $childPath = Join-Path $stagingRoot 'install-fips-elevated.ps1'
        [System.IO.File]::WriteAllText($childPath, $editFnText + $fipsChildBody, (New-Object System.Text.UTF8Encoding($false)))

        Write-Host "==> Installing FIPS service (Administrator approval required)..." -ForegroundColor Cyan
        $env:APPWEAVER_FIPS_STAGING = $stagingRoot
        $env:APPWEAVER_FIPS_PKGDIR = $pkgDir
        $env:APPWEAVER_FIPS_FRESH = if ($freshInstall) { '1' } else { '0' }
        try {
            $childProc = Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $childPath) -Verb RunAs -Wait -PassThru
        } catch {
            throw "FIPS elevation was not completed ($($_.Exception.Message)). See log: $(Join-Path $stagingRoot 'fips-install.log')"
        } finally {
            Remove-Item Env:APPWEAVER_FIPS_STAGING -ErrorAction SilentlyContinue
            Remove-Item Env:APPWEAVER_FIPS_PKGDIR -ErrorAction SilentlyContinue
            Remove-Item Env:APPWEAVER_FIPS_FRESH -ErrorAction SilentlyContinue
        }
        if ($childProc.ExitCode -ne 0) {
            Write-Host "  ! Elevated FIPS child exited with code $($childProc.ExitCode); checking its result file." -ForegroundColor Yellow
        }

        $resultPath = Join-Path $stagingRoot 'fips-result.json'
        if (-not (Test-Path -LiteralPath $resultPath)) {
            throw "FIPS elevated setup produced no result. See log: $(Join-Path $stagingRoot 'fips-install.log')"
        }
        $fipsResult = ([System.IO.File]::ReadAllText($resultPath, [System.Text.Encoding]::UTF8) | ConvertFrom-Json)
        if ($fipsResult.status -eq 'failed') {
            throw "FIPS setup failed: $($fipsResult.error) (log: $(Join-Path $stagingRoot 'fips-install.log'))"
        }
        if (-not $version -and $fipsResult.version) { $version = [string]$fipsResult.version }
        return [pscustomobject]@{
            Status = [string]$fipsResult.status
            Version = $version
            IPv6 = [string]$fipsResult.ipv6
            Persistent = [string]$fipsResult.persistent
            Tun = [string]$fipsResult.tun
        }
    }

    Refresh-SessionPath

    Write-Host ""
    Write-Host "Installing AppWeaver (Windows)" -ForegroundColor Cyan
    Write-Host ""

    # Step 1: Pre-requisite checks (Git)
    Write-Host "==> Checking essential tools..." -ForegroundColor Cyan

    $gitWasMissing = -not (Get-Command git -ErrorAction SilentlyContinue)

    if ($gitWasMissing) {
        Write-Host "  ! Git not found. Attempting automatic installation via winget..." -ForegroundColor Yellow
        if (Get-Command winget -ErrorAction SilentlyContinue) {
            try {
                winget install --id Git.Git -e --source winget --accept-package-agreements --accept-source-agreements --silent
                if ($LASTEXITCODE -ne 0) {
                    throw "winget exited with code $LASTEXITCODE"
                }
            } catch {
                Write-Host "  ! Automatic Git installation via winget failed: $_" -ForegroundColor Yellow
            }
            Refresh-SessionPath
        } else {
            Write-Host "  ! 'winget' was not found, so Git cannot be installed automatically." -ForegroundColor Yellow
        }
    }

    if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
        Write-Host "Error: 'git' is required to install AppWeaver." -ForegroundColor Red
        Write-Host "Please install Git and rerun this script." -ForegroundColor Yellow
        Write-Host "  Using winget: winget install --id Git.Git -e --source winget" -ForegroundColor Yellow
        Write-Host "  Or download from: https://git-scm.com/download/win" -ForegroundColor Yellow
        throw "'git' is required to install AppWeaver."
    }
    if ($gitWasMissing) {
        Write-Host "  ✓ Git installed successfully." -ForegroundColor Green
    } else {
        Write-Host "  ✓ Git detected." -ForegroundColor Green
    }

    # Step 2: Auto-install Dependencies (Bun, OpenCode, ngit)
    if ($SkipDeps -eq "1") {
        Write-Host "==> Skipping automatic dependency installation (APPWEAVER_SKIP_DEPS=1)." -ForegroundColor Cyan
    } else {
        # Bun
        if (-not (Get-Command bun -ErrorAction SilentlyContinue)) {
            Write-Host "==> Installing Bun runtime..." -ForegroundColor Cyan
            irm https://bun.sh/install.ps1 | iex
            Refresh-SessionPath

            if (-not (Get-Command bun -ErrorAction SilentlyContinue)) {
                throw "Bun was installed but cannot be executed in this session."
            }
            $installedBunVer = try { (bun --version) } catch { "installed" }
            Write-Host "  ✓ Bun installed successfully ($installedBunVer)." -ForegroundColor Green
        } else {
            $existingBunVer = try { (bun --version) } catch { "detected" }
            Write-Host "  ✓ Bun is already installed ($existingBunVer)." -ForegroundColor Green
        }

        # OpenCode (AI backend)
        if (-not (Get-Command opencode -ErrorAction SilentlyContinue)) {
            Write-Host "==> Installing OpenCode AI runtime..." -ForegroundColor Cyan
            try {
                bun install -g opencode-ai
            } catch {
                Write-Host "  ! Global bun install of opencode-ai encountered an issue: $_" -ForegroundColor Yellow
            }
            Refresh-SessionPath

            if (-not (Get-Command opencode -ErrorAction SilentlyContinue)) {
                Write-Host "  ! OpenCode was installed, but 'opencode' was not immediately found in session PATH." -ForegroundColor Yellow
            } else {
                Write-Host "  ✓ OpenCode installed successfully." -ForegroundColor Green
            }
        } else {
            Write-Host "  ✓ OpenCode is already installed." -ForegroundColor Green
        }

        # ngit (Nostr Git remotes & app updates)
        if (-not (Get-Command ngit -ErrorAction SilentlyContinue)) {
            Write-Host "==> Installing ngit (Nostr Git remote helper)..." -ForegroundColor Cyan
            try {
                iwr -useb https://ngit.dev/install.ps1 | iex
            } catch {
                Write-Host "  ! ngit installer script encountered an issue: $_" -ForegroundColor Yellow
            }
            Refresh-SessionPath

            if (-not (Get-Command ngit -ErrorAction SilentlyContinue)) {
                Write-Host "  ! ngit installer completed, but 'ngit' was not immediately found in session PATH." -ForegroundColor Yellow
            } else {
                Write-Host "  ✓ ngit installed successfully." -ForegroundColor Green
            }
        } else {
            Write-Host "  ✓ ngit is already installed." -ForegroundColor Green
        }
    }

    # Step 3: Clone & Install AppWeaver
    Write-Host "==> Setting up AppWeaver repository in '$TargetDir'..." -ForegroundColor Cyan

    if (Test-Path $TargetDir) {
        if ((Test-Path "$TargetDir\package.json") -and (Test-Path "$TargetDir\.git")) {
            Write-Host "  ! Target directory '$TargetDir' already contains an existing AppWeaver installation." -ForegroundColor Yellow
            Write-Host "==> Updating dependencies in existing directory..." -ForegroundColor Cyan
            Push-Location $TargetDir
            try {
                bun install
                if ($LASTEXITCODE -ne 0) {
                    throw "bun install failed with exit code $LASTEXITCODE"
                }
            } finally {
                Pop-Location
            }
        } elseif (@(Get-ChildItem -Path $TargetDir -Force).Count -gt 0) {
            throw "Target directory '$TargetDir' already exists and is not empty. Please specify a different directory with APPWEAVER_DIR."
        } else {
            git clone --depth=1 https://github.com/getappweaver/core.git $TargetDir
            if ($LASTEXITCODE -ne 0) {
                throw "git clone failed with exit code $LASTEXITCODE"
            }
            Push-Location $TargetDir
            try {
                bun install
                if ($LASTEXITCODE -ne 0) {
                    throw "bun install failed with exit code $LASTEXITCODE"
                }
            } finally {
                Pop-Location
            }
        }
    } else {
        git clone --depth=1 https://github.com/getappweaver/core.git $TargetDir
        if ($LASTEXITCODE -ne 0) {
            throw "git clone failed with exit code $LASTEXITCODE"
        }
        Push-Location $TargetDir
        try {
            bun install
            if ($LASTEXITCODE -ne 0) {
                throw "bun install failed with exit code $LASTEXITCODE"
            }
        } finally {
            Pop-Location
        }
    }

    Write-Host "  ✓ AppWeaver core installed and dependencies prepared." -ForegroundColor Green

    # Step 3b: Optional FIPS (Android Companion mesh network)
    # Detection first: an existing install is reused without asking.
    # Otherwise a single opt-in question; identity and rendezvous need no
    # further questions (persistent identity is automatic, rendezvous open).
    Write-Host "==> Checking FIPS (Android Companion)..." -ForegroundColor Cyan
    $fipsSummary = "not requested"
    $fipsInfo = Test-FipsInstalled
    $fipsAlready = [bool]($fipsInfo.Binary -or $fipsInfo.Service)

    if ($fipsAlready) {
        Write-Host "  ✓ FIPS is already installed on this machine; reusing it (identity and config are preserved)." -ForegroundColor Green
    }

    $wantFips = $false
    if ($SkipDeps -eq "1") {
        Write-Host "  ! Skipping FIPS download/install (APPWEAVER_SKIP_DEPS=1)." -ForegroundColor Yellow
        if ($fipsAlready) {
            $existingStatus = Get-FipsStatusInfo
            $fipsParts = @()
            if ($existingStatus) {
                if ($null -ne $existingStatus.persistent) { $fipsParts += "persistent=$($existingStatus.persistent)" }
                if ($existingStatus.tun_state) { $fipsParts += "tun=$($existingStatus.tun_state)" }
            }
            $fipsSummary = "already installed"
            if ($fipsParts.Count -gt 0) { $fipsSummary = "already installed ($($fipsParts -join ', '))" }
        } else {
            $fipsSummary = "skipped (APPWEAVER_SKIP_DEPS=1)"
        }
    } elseif ($fipsAlready) {
        $wantFips = $true
    } elseif ($WithFipsOverride -eq "1") {
        $wantFips = $true
    } elseif ($WithFipsOverride -eq "0") {
        Write-Host "  ! Skipping optional FIPS install (APPWEAVER_WITH_FIPS=0)." -ForegroundColor Yellow
    } elseif ([Console]::IsInputRedirected) {
        Write-Host "  ! Non-interactive session: skipping optional FIPS install. Set APPWEAVER_WITH_FIPS=1 to install FIPS automatically." -ForegroundColor Yellow
        $fipsSummary = "not requested (non-interactive)"
    } else {
        $fipsAnswer = Read-Host "Do you want to install FIPS to be able to use the Android Companion App? [y/N]"
        $wantFips = ($fipsAnswer.Trim() -match '^(y|yes)$')
        if (-not $wantFips) {
            Write-Host "  ! Skipping optional FIPS install. You can install it later from https://github.com/jmcorgan/fips/releases" -ForegroundColor Yellow
        }
    }

    if ($wantFips) {
        try {
            $fipsResult = Invoke-FipsSetup -AlreadyInstalled:$fipsAlready
            $fipsStatusWord = if ($fipsResult.Status -eq 'already') { 'already installed' } else { 'installed' }
            $fipsParts = @()
            if ($fipsResult.Version) { $fipsParts += $fipsResult.Version }
            if ($fipsResult.Persistent) { $fipsParts += "persistent=$($fipsResult.Persistent)" }
            if ($fipsResult.Tun) { $fipsParts += "tun=$($fipsResult.Tun)" }
            $fipsSummary = $fipsStatusWord
            if ($fipsParts.Count -gt 0) { $fipsSummary = "$fipsStatusWord ($($fipsParts -join ', '))" }
            Write-Host "  ✓ FIPS $fipsStatusWord." -ForegroundColor Green
            $fipsIpv6 = $fipsResult.IPv6
            if (-not $fipsIpv6) {
                Refresh-SessionPath
                $liveStatus = Get-FipsStatusInfo
                if ($liveStatus) { $fipsIpv6 = [string]$liveStatus.ipv6_addr }
            }
            if ($fipsIpv6) {
                New-FipsCompanionPem -IPv6Address $fipsIpv6
            } else {
                Write-Host "  ! Skipping companion TLS pem: FIPS mesh IPv6 not reported yet (start FIPS, then restart AppWeaver)." -ForegroundColor Yellow
            }
        } catch {
            Write-Host "  ! FIPS setup did not complete: $_" -ForegroundColor Yellow
            Write-Host "    AppWeaver installation continues without FIPS; the Android Companion needs it later." -ForegroundColor Yellow
            Write-Host "    Manual FIPS install: download the latest Windows zip from https://github.com/jmcorgan/fips/releases" -ForegroundColor Yellow
            Write-Host "    Stage wintun.dll next to fips.exe (https://www.wintun.net/builds/wintun-0.14.1.zip -> wintun\bin\amd64\wintun.dll)," -ForegroundColor Yellow
            Write-Host "    then run install-service.ps1 from an elevated PowerShell. Logs: %TEMP%\AppWeaverFips\*\fips-install.log and %ProgramData%\fips\fips.log" -ForegroundColor Yellow
            $fipsSummary = "failed (see manual steps above)"
        }
        Refresh-SessionPath
    }

    # Step 3c: Optional coding CLIs and ACP adapters
    $claudeSummary = Install-OptionalAcp -Title 'Claude Code' -Components ([ordered]@{
        ACP = @{ Package = '@agentclientprotocol/claude-agent-acp'; Commands = @('claude-agent-acp', 'claude-code-acp') }
        CLI = @{ Package = '@anthropic-ai/claude-code'; Commands = @('claude') }
    }) -OverrideName 'APPWEAVER_WITH_CLAUDE_ACP' -OverrideValue $WithClaudeAcpOverride `
        -NextSteps 'If needed, sign in with claude (claude.cmd for an npm install), then select /bot backend acp claude in AppWeaver.'
    $codexSummary = Install-OptionalAcp -Title 'Codex' -Components ([ordered]@{
        ACP = @{ Package = '@agentclientprotocol/codex-acp'; Commands = @('codex-acp') }
        CLI = @{ Package = '@openai/codex'; Commands = @('codex') }
    }) -OverrideName 'APPWEAVER_WITH_CODEX_ACP' -OverrideValue $WithCodexAcpOverride `
        -NextSteps 'If needed, sign in with codex login (codex.cmd login for an npm install), then select /bot backend acp codex in AppWeaver.'

    # Step 4: Summary Banner
    $bunVer = try { (bun --version) } catch { "not found" }
    $opencodeVer = try { (opencode --version) } catch { "installed" }
    $gitVer = try { (git --version) } catch { "not found" }
    $ngitVer = try { (ngit --version) } catch { "installed" }

    Write-Host ""
    Write-Host "✓ AppWeaver installation complete!" -ForegroundColor Green
    Write-Host ""
    Write-Host "  Directory : $TargetDir"
    Write-Host "  Bun       : $bunVer"
    Write-Host "  OpenCode  : $opencodeVer"
    Write-Host "  Git       : $gitVer"
    Write-Host "  ngit      : $ngitVer"
    Write-Host "  FIPS      : $fipsSummary"
    Write-Host "  Claude    : $claudeSummary"
    Write-Host "  Codex     : $codexSummary"
    Write-Host ""
    Write-Host "To start AppWeaver again later: cd $TargetDir; bun run start" -ForegroundColor DarkGray
    if ($fipsSummary -like 'installed*' -or $fipsSummary -like 'already installed*') {
        Write-Host "  Note      : Start AppWeaver from a new terminal or after refreshing PATH so fipsctl is found." -ForegroundColor DarkGray
    }
    Write-Host ""

    if ($NoStart -eq "1") {
        Write-Host "Next steps:" -ForegroundColor White
        Write-Host "  cd $TargetDir"
        Write-Host "  bun run start"
        Write-Host ""
        return
    }

    Write-Host "==> Starting AppWeaver..." -ForegroundColor Cyan
    Set-Location $TargetDir
    bun run start
}

Install-AppWeaver
