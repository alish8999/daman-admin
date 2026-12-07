<#
.SYNOPSIS
    Deploy a newly-built generic installer to R2 and update the website's download links.

.DESCRIPTION
    Takes a version number, finds the matching 64-bit and 32-bit generic installer .exe files
    in clients-build/generic/, uploads both to the daman-installers R2 bucket (--remote, not the
    local simulated one), verifies both are actually live at dl.damansoft.com with matching file
    sizes, and rewrites daman-website/index.html's four download links (AR/EN x 64-bit/32-bit) to
    point at the new files.

    Also uploads latest.yml + the 64-bit installer's .blockmap, and latest-x86.yml + the 32-bit
    installer's .blockmap, if BuildService.java's generic build produced them (only true once
    package.json's build.publish is a "generic" provider pointed at https://dl.damansoft.com/ -
    see the Windows auto-update feature). These are what the shipped app's own update-checker
    reads to detect and download a newer version; without them, everything above still works
    exactly as before, auto-update just stays inert. electron-updater has no built-in per-
    architecture channel file on Windows, so the 32-bit build uses a distinct channel name
    ("latest-x86") instead of colliding with the 64-bit one on plain "latest.yml" - see
    update-checker.js and BuildService.java's copyUpdateMetadataIfPresent() for the other two
    pieces of this. Missing any of these four files is a warning, not a failure - not every
    version needs to support auto-update retroactively, on either architecture.

    Commits and pushes the index.html change automatically once the links are rewritten -
    daman-website deploys via GitHub Pages on push, so this is what actually makes the new
    version live on the public download page (separate from the two Cloudflare-hosted pieces
    this repo's other deploy scripts handle). The commit is scoped to index.html only, never
    a blanket "git add -A", so nothing else sitting uncommitted in that repo gets swept in.

.PARAMETER Version
    The version string exactly as it appears in the built filenames, e.g. "1.0.4"
    (matches Daman_1.0.4_generic.exe / 32-Daman_1.0.4_generic.exe).

.EXAMPLE
    .\deploy-generic-release.ps1 -Version 1.0.4
#>

param(
    [Parameter(Mandatory = $true)]
    [string]$Version
)

$ErrorActionPreference = "Stop"

$BuildDir     = "D:\Daman\src\clients-build\generic"
$WebsiteIndex = "D:\Daman\src\daman-website\index.html"
$Bucket       = "daman-installers"
$DownloadHost = "dl.damansoft.com"

# Cloudflare caches the installers for up to 4h, so re-uploading under the same name left
# the old copy at the edge - and the verify step below read that stale copy. Purge every
# URL this run uploaded, then verify with a cache-busting query so the check hits the origin.
function Invoke-CloudflarePurge {
    param([Parameter(Mandatory)][string[]]$Urls)
    $zone  = $env:DAMAN_CF_ZONE_ID
    $token = $env:DAMAN_CF_API_TOKEN
    if (-not $zone -or -not $token) {
        Write-Warning "Cloudflare cache NOT purged: set DAMAN_CF_ZONE_ID and DAMAN_CF_API_TOKEN (token needs Zone > Cache Purge). Clients may get a stale installer for up to 4h."
        return
    }
    $endpoint = "https://api.cloudflare.com/client/v4/zones/$zone/purge_cache"
    $headers  = @{ Authorization = "Bearer $token" }
    $purged = 0
    for ($i = 0; $i -lt $Urls.Count; $i += 30) {
        $batch = $Urls[$i..([Math]::Min($i + 29, $Urls.Count - 1))]
        $body  = @{ files = @($batch) } | ConvertTo-Json
        try {
            $resp = Invoke-RestMethod -Uri $endpoint -Method Post -Headers $headers -ContentType "application/json" -Body $body -TimeoutSec 30
            if ($resp.success -eq $true) {
                $purged += @($batch).Count
            } else {
                Write-Warning "Cloudflare purge failed: $(($resp.errors | ForEach-Object { "[$($_.code)] $($_.message)" }) -join '; ')"
            }
        } catch {
            Write-Warning "Cloudflare purge request failed: $($_.Exception.Message)"
        }
    }
    if ($purged -gt 0) { Write-Host "    Purged $purged URLs from Cloudflare cache" -ForegroundColor DarkGray }
}

# Fetch the URL past Cloudflare's cache: a unique query string plus Cache-Control: no-cache.
function Get-UncachedHead {
    param([Parameter(Mandatory)][string]$Url, [int]$TimeoutSec = 30)
    $sep = if ($Url.Contains('?')) { '&' } else { '?' }
    $busted = "$Url${sep}nocache=$([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())"
    Invoke-WebRequest -Uri $busted -Method Head -Headers @{ 'Cache-Control' = 'no-cache' } -TimeoutSec $TimeoutSec -UseBasicParsing
}

# Named Daman-Accounting_ between 2026-11-17 and 1.6.0; back to Daman_ from
# 1.6.1 on, matching BuildService.relocateArtifact(). The REPLACE patterns below
# deliberately match BOTH spellings: the live page still points at a
# Daman-Accounting_ build until this script rewrites it, and a pattern that knew
# only one name would find nothing, change nothing, and report "already up to
# date" on a page still offering the previous version.
$File64 = "Daman_${Version}_generic.exe"
$File32 = "32-Daman_${Version}_generic.exe"
$Path64 = Join-Path $BuildDir $File64
$Path32 = Join-Path $BuildDir $File32

# Auto-update metadata (Windows generic build only) - optional, unlike the two installers
# above. Present only once package.json's build.publish is a "generic" provider pointed at
# https://dl.damansoft.com/ (see the Windows auto-update feature) and BuildService.java's
# copyUpdateMetadataIfPresent() found them next to the freshly-built installer. Separate
# channel files per architecture (latest.yml / latest-x86.yml) - see this script's own
# .DESCRIPTION for why they can't share one file.
$LatestYml     = "latest.yml"
$LatestYmlX86  = "latest-x86.yml"
$Blockmap64    = "$File64.blockmap"
$Blockmap32    = "$File32.blockmap"
$PathLatestYml     = Join-Path $BuildDir $LatestYml
$PathLatestYmlX86  = Join-Path $BuildDir $LatestYmlX86
$PathBlockmap64    = Join-Path $BuildDir $Blockmap64
$PathBlockmap32    = Join-Path $BuildDir $Blockmap32

if (-not (Test-Path $Path64)) { throw "Not found: $Path64 - build the generic installer first." }
if (-not (Test-Path $Path32)) { throw "Not found: $Path32 - build the 32-bit generic installer first." }

Write-Host "==> [1/5] Uploading $File64 to R2..." -ForegroundColor Cyan
npx wrangler r2 object put "$Bucket/$File64" --file "$Path64" --remote
if ($LASTEXITCODE -ne 0) { throw "Upload failed for $File64." }

Write-Host "==> [2/5] Uploading $File32 to R2..." -ForegroundColor Cyan
npx wrangler r2 object put "$Bucket/$File32" --file "$Path32" --remote
if ($LASTEXITCODE -ne 0) { throw "Upload failed for $File32." }

Write-Host "==> [3/5] Uploading auto-update metadata to R2 (if present)..." -ForegroundColor Cyan
$uploadedMetadata = @()
$metadataFiles = @(
    @{ Name = $Blockmap64;   Path = $PathBlockmap64 },
    @{ Name = $Blockmap32;   Path = $PathBlockmap32 },
    @{ Name = $LatestYml;    Path = $PathLatestYml },
    @{ Name = $LatestYmlX86; Path = $PathLatestYmlX86 }
)
foreach ($meta in $metadataFiles) {
    if (Test-Path $meta.Path) {
        npx wrangler r2 object put "$Bucket/$($meta.Name)" --file "$($meta.Path)" --remote
        if ($LASTEXITCODE -ne 0) { throw "Upload failed for $($meta.Name)." }
        $uploadedMetadata += @{ Name = $meta.Name; LocalSize = (Get-Item $meta.Path).Length }
    } else {
        Write-Host "    Skipping $($meta.Name) - not found (this version/architecture wasn't built with auto-update support)." -ForegroundColor Yellow
    }
}

Write-Host "==> [4/5] Verifying all uploaded files are live at https://$DownloadHost ..." -ForegroundColor Cyan
$localSize64 = (Get-Item $Path64).Length
$localSize32 = (Get-Item $Path32).Length

$checks = @(
    @{ Name = $File64; LocalSize = $localSize64 },
    @{ Name = $File32; LocalSize = $localSize32 }
) + $uploadedMetadata
Invoke-CloudflarePurge -Urls @($checks | ForEach-Object { "https://$DownloadHost/$($_.Name)" })
foreach ($check in $checks) {
    $url = "https://$DownloadHost/$($check.Name)"
    $resp = Get-UncachedHead -Url $url -TimeoutSec 30
    $remoteSize = [int64]$resp.Headers["Content-Length"]
    if ($resp.StatusCode -ne 200) { throw "$url returned HTTP $($resp.StatusCode)" }
    if ($remoteSize -ne $check.LocalSize) { throw "$url size mismatch: local=$($check.LocalSize) remote=$remoteSize - upload may be incomplete." }
    Write-Host "    OK: $url ($remoteSize bytes)" -ForegroundColor DarkGray
}

Write-Host "==> [5/5] Updating daman-website/index.html download links..." -ForegroundColor Cyan
# Read/write as raw UTF-8 without adding a BOM - index.html has Arabic text, and
# Set-Content's "UTF8" encoding in Windows PowerShell 5.1 always adds a BOM, which
# would show up as a spurious byte-level diff even when nothing else changed.
$html = [System.IO.File]::ReadAllText($WebsiteIndex, [System.Text.Encoding]::UTF8)
# The host in each pattern is load-bearing: without it the 64-bit pattern would
# also match inside a 32-Daman... URL and rewrite half of it.
$newHtml = $html -replace "https://$DownloadHost/Daman(-Accounting)?_[\d.]+_generic\.exe", "https://$DownloadHost/$File64"
$newHtml = $newHtml -replace "https://$DownloadHost/32-Daman(-Accounting)?_[\d.]+_generic\.exe", "https://$DownloadHost/$File32"
# The "latest version" buttons also show the version number in their label.
$newHtml = $newHtml -replace '(<span class="dl-version">)[\d.]+(</span>)', "`${1}$Version`${2}"

# Every marker this script claims to maintain has to be in the file once the rewrite is done.
# When a -replace matches nothing - a restyle renames the class, drops the <span>, or moves the
# label - $newHtml comes back byte-identical to $html, and nothing downstream can tell that
# apart from "the page already says $Version". Assert the end state instead of trusting the
# patterns, so a site redesign fails this release loudly rather than silently freezing the
# download page on whatever version it happened to be showing.
foreach ($expected in @("<span class=`"dl-version`">$Version</span>",
                        "https://$DownloadHost/$File64",
                        "https://$DownloadHost/$File32")) {
    if (-not $newHtml.Contains($expected)) {
        throw "index.html does not contain '$expected' after the rewrite - the markers this script edits are no longer on the page in the shape it expects. Fix the page (or the patterns above) before calling $Version released."
    }
}

if ($newHtml -eq $html) {
    Write-Host "    No link changed - this checkout already references $Version." -ForegroundColor DarkGray
} else {
    $utf8NoBom = New-Object System.Text.UTF8Encoding $false
    [System.IO.File]::WriteAllText($WebsiteIndex, $newHtml, $utf8NoBom)
    Write-Host "    Updated: $WebsiteIndex" -ForegroundColor DarkGray
}

# The public page is built from the REMOTE branch, never from this checkout, so rewriting the
# file locally proves nothing on its own. A run whose push fails leaves a commit that exists
# only here - and because the file then already carries the new version, every later run of
# that same version took the "nothing changed" path above and reported success in green while
# damansoft.com kept offering the previous build. That is exactly how 1.7.0's installer went
# live on dl.damansoft.com while the download page stayed on 1.6.8 for two days. So reconcile
# with the remote and verify what is actually published on EVERY run, changed or not.
Write-Host "==> Publishing daman-website..." -ForegroundColor Cyan
$WebsiteDir = Split-Path $WebsiteIndex -Parent
Push-Location $WebsiteDir
try {
    if ($newHtml -ne $html) {
        git add -- index.html
        if ($LASTEXITCODE -ne 0) { throw "git add failed in $WebsiteDir." }

        git commit -m "chore: bump generic installer to $Version"
        if ($LASTEXITCODE -ne 0) { throw "git commit failed in $WebsiteDir." }

        Write-Host "    Committed: $((git rev-parse --short HEAD).Trim())" -ForegroundColor DarkGray
    }

    $upstream = (git rev-parse --abbrev-ref --symbolic-full-name '@{upstream}')
    if ($LASTEXITCODE -ne 0 -or -not $upstream) { throw "$WebsiteDir's current branch tracks no remote branch, so there is no way to tell what the public page is serving. Set an upstream and re-run." }
    $upstream = $upstream.Trim()

    git fetch origin
    if ($LASTEXITCODE -ne 0) { throw "git fetch failed in $WebsiteDir - cannot tell what $upstream is serving." }

    $pending = (git rev-list --count "$upstream..HEAD").Trim()
    if ($pending -ne "0") {
        Write-Host "    $pending commit(s) not on $upstream - pushing..." -ForegroundColor DarkGray
        git push
        if ($LASTEXITCODE -ne 0) { throw "git push failed - $pending commit(s) exist locally in $WebsiteDir but are NOT live. Push them manually once you have resolved the issue: cd $WebsiteDir; git push" }
    }

    # Blob identity, not a text search: this compares the exact index.html bytes the site is
    # built from against the ones this run produced, with no console encoding in the way. It
    # is the one check that tells "pushed" apart from "published".
    $localBlob  = (git rev-parse "HEAD:index.html").Trim()
    $remoteBlob = (git rev-parse "${upstream}:index.html").Trim()
    if ($localBlob -ne $remoteBlob) {
        throw "$upstream's index.html ($remoteBlob) is not the one this run produced ($localBlob) - the public download page would still offer a different version. Inspect $WebsiteDir before calling $Version released."
    }

    Write-Host "    $upstream carries $Version - GitHub Pages will redeploy shortly." -ForegroundColor DarkGray
}
finally {
    Pop-Location
}

Write-Host ""
Write-Host "==> Done. $Version is live on $DownloadHost and on the website's published branch." -ForegroundColor Green
