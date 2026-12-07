<#
.SYNOPSIS
    Deploy a newly-built Android APK to R2 and update the website's download links.

.DESCRIPTION
    The phone till's counterpart to deploy-generic-release.ps1, and deliberately the
    same shape: find the built artifact, upload it to the daman-installers R2 bucket
    (--remote, not the local simulated one), verify it is actually live at
    dl.damansoft.com with a matching file size, rewrite daman-website/index.html's
    Android links, then commit and push - daman-website deploys via GitHub Pages, so
    the push is what makes the new version downloadable.

    One step has no equivalent on the Windows side and it is the important one:
    SIGNATURE VERIFICATION. Gradle's assembleRelease succeeds whether or not the
    signing properties exist; without them it produces app-release-unsigned.apk,
    which Android refuses to install with a message that tells the shop nothing.
    That file is useful for proving the pipeline and must never reach the website,
    so this script runs apksigner and refuses anything it will not vouch for. The
    cost of being wrong is a dead download link that looks like a broken app.

    It also publishes latest-android.json at the bucket root - the phone till's
    counterpart to latest.yml. The app reads it on start, every few hours and from
    its "check for updates" button, and when the version there is newer it offers
    the download (the APK link below, opened in the phone's browser). The release
    notes in it come from <apk>.notes.json, which the admin build writes next to
    the APK; without that file the feed still goes up, just with no notes.

    The feed is written LAST among the R2 uploads and only after the APK itself is
    verified live, so no phone is ever told about a file that is not there yet. A
    -SkipWebsite run does not touch it either: a build for one tester must not be
    offered to every shop.

.PARAMETER Version
    The version string exactly as it appears in the built filename, e.g. "1.5.1"
    (matches Daman_1.5.1_generic.apk).

.PARAMETER SkipWebsite
    Upload and verify, but leave index.html and latest-android.json alone and push
    nothing. For putting a build somewhere a tester can reach without announcing it
    to every visitor or offering it to every phone.

.EXAMPLE
    .\deploy-mobile-release.ps1 -Version 1.5.1
#>

param(
    [Parameter(Mandatory = $true)]
    [string]$Version,

    [switch]$SkipWebsite
)

$ErrorActionPreference = "Stop"

$BuildDir     = "D:\Daman\src\clients-build\generic"
$WebsiteIndex = "D:\Daman\src\daman-website\index.html"
$Bucket       = "daman-installers"
$DownloadHost = "dl.damansoft.com"

# Cloudflare caches the APK for up to 4h, so re-uploading under the same name left the
# old copy at the edge - and the verify step below read that stale copy. Purge every URL
# this run uploaded, then verify with a cache-busting query so the check hits the origin.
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

# Append a unique query string so a fetch goes past Cloudflare's cache to the origin.
function Get-CacheBustedUrl {
    param([Parameter(Mandatory)][string]$Url)
    $sep = if ($Url.Contains('?')) { '&' } else { '?' }
    "$Url${sep}nocache=$([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())"
}
$NoCacheHeaders = @{ 'Cache-Control' = 'no-cache' }

$ApkName = "Daman_${Version}_generic.apk"
$ApkPath = Join-Path $BuildDir $ApkName

# The phone's update feed. A fixed name at the bucket root, overwritten by every
# release, so the app finds it at one URL forever - see the .DESCRIPTION above.
$FeedName  = "latest-android.json"
$NotesPath = "$ApkPath.notes.json"

if (-not (Test-Path $ApkPath)) {
    throw "Not found: $ApkPath - build the Android app first (admin dashboard: Build -> Android (.apk))."
}

Write-Host "==> [1/6] Verifying the APK is signed..." -ForegroundColor Cyan

# apksigner ships with the build-tools, whose directory is versioned. Take the
# highest version present rather than pinning one, so an SDK update does not
# silently break the only check standing between an unsigned build and the
# public download page.
$sdkRoot = $env:ANDROID_HOME
if (-not $sdkRoot) { $sdkRoot = $env:ANDROID_SDK_ROOT }
if (-not $sdkRoot) { $sdkRoot = Join-Path $env:LOCALAPPDATA "Android\Sdk" }

$apksigner = Get-ChildItem -Path (Join-Path $sdkRoot "build-tools") -Filter "apksigner.bat" -Recurse -ErrorAction SilentlyContinue |
             Sort-Object FullName -Descending |
             Select-Object -First 1

if (-not $apksigner) {
    throw "apksigner not found under $sdkRoot\build-tools. Refusing to publish an APK whose signature cannot be checked - an unsigned one installs on nothing and looks like a broken download."
}

if ($ApkName -match "unsigned") {
    throw "$ApkName is named unsigned. Set damanKeystoreFile / damanKeystorePassword / damanKeyAlias / damanKeyPassword in C:\Users\ASUS\.gradle\gradle.properties and rebuild - see Docs\superpowers\runbooks\android-build.md."
}

# apksigner is a .bat wrapper around a JAR and finds a JVM only through JAVA_HOME or
# `java` on PATH. The deploy agent's PowerShell has neither here, and the wrapper's own
# "JAVA_HOME is not set" arrives as a non-zero exit code - which the check below would
# report as a bad signature, sending the owner off to rebuild an APK that was signed fine.
if (-not $env:JAVA_HOME -and -not (Get-Command java -ErrorAction SilentlyContinue)) {
    $jdk = $env:DAMAN_JAVA_HOME
    if (-not $jdk) {
        $jdk = Get-ChildItem -Path (Join-Path $env:USERPROFILE ".jdks") -Directory -ErrorAction SilentlyContinue |
               Where-Object { Test-Path (Join-Path $_.FullName "bin\java.exe") } |
               Sort-Object Name -Descending |
               Select-Object -First 1 -ExpandProperty FullName
    }
    # Android Studio ships its own JRE, so a machine with the SDK almost always has this one.
    if (-not $jdk -and (Test-Path "C:\Program Files\Android\Android Studio\jbr\bin\java.exe")) {
        $jdk = "C:\Program Files\Android\Android Studio\jbr"
    }
    if (-not $jdk) {
        throw "No JDK found for apksigner. Set JAVA_HOME (or DAMAN_JAVA_HOME) to a JDK and re-run - this says nothing about the APK's signature, only that it cannot be checked."
    }
    $env:JAVA_HOME = $jdk
    Write-Host "    JDK for apksigner: $jdk" -ForegroundColor DarkGray
}
# 2>&1 keeps apksigner's stderr with its output so a real refusal is readable - but in
# Windows PowerShell 5.1 those lines arrive as ErrorRecords, and under the Stop preference
# set at the top of this script the first one throws before $LASTEXITCODE is ever read.
# apksigner warns on stdout and stderr routinely (unprotected META-INF entries on every
# Gradle build, "a restricted method has been called" on JDK 26), so under Stop a passing
# verification aborted the deploy with a NativeCommandError naming no cause. The exit code
# is the verdict; it is captured on the very next line, before anything can overwrite it.
$previousEap = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
$certs = & $apksigner.FullName verify --print-certs $ApkPath 2>&1
$signerExit = $LASTEXITCODE
$ErrorActionPreference = $previousEap
if ($signerExit -ne 0) {
    Write-Host ($certs | Out-String) -ForegroundColor DarkGray
    throw "apksigner refused $ApkName. An unsigned or badly signed APK installs on no phone - fix the signing config and rebuild before deploying."
}
Write-Host "    Signed OK." -ForegroundColor DarkGray
($certs | Select-String "Signer #1 certificate (DN|SHA-256)") | ForEach-Object {
    Write-Host "    $($_.Line.Trim())" -ForegroundColor DarkGray
}

Write-Host "==> [2/6] Uploading $ApkName to R2..." -ForegroundColor Cyan
npx wrangler r2 object put "$Bucket/$ApkName" --file "$ApkPath" --remote
if ($LASTEXITCODE -ne 0) { throw "Upload failed for $ApkName." }

Write-Host "==> [3/6] Verifying it is live at https://$DownloadHost ..." -ForegroundColor Cyan
$localSize = (Get-Item $ApkPath).Length
$url  = "https://$DownloadHost/$ApkName"
Invoke-CloudflarePurge -Urls @($url)
$resp = Invoke-WebRequest -Uri (Get-CacheBustedUrl $url) -Method Head -Headers $NoCacheHeaders -TimeoutSec 60 -UseBasicParsing
$remoteSize = [int64]$resp.Headers["Content-Length"]
if ($resp.StatusCode -ne 200) { throw "$url returned HTTP $($resp.StatusCode)" }
if ($remoteSize -ne $localSize) { throw "$url size mismatch: local=$localSize remote=$remoteSize - upload may be incomplete." }
Write-Host "    OK: $url ($remoteSize bytes)" -ForegroundColor DarkGray

if ($SkipWebsite) {
    Write-Host ""
    Write-Host "==> Done. $ApkName is live at $url. Website and update feed left untouched (-SkipWebsite)." -ForegroundColor Green
    return
}

Write-Host "==> [4/6] Publishing the phone update feed ($FeedName)..." -ForegroundColor Cyan
$notes = $null
if (Test-Path $NotesPath) {
    $notes = Get-Content -Raw -Encoding UTF8 $NotesPath | ConvertFrom-Json
    # A notes file left over from another build of this name would describe the wrong
    # release; better no notes than someone else's.
    if ($notes.version -and $notes.version -ne $Version) {
        Write-Host "    $NotesPath is for $($notes.version), not $Version - publishing without notes." -ForegroundColor Yellow
        $notes = $null
    }
} else {
    Write-Host "    No $([System.IO.Path]::GetFileName($NotesPath)) - publishing without notes (rebuild from the admin to include them)." -ForegroundColor Yellow
}

# The phone checks the download against these two before it trusts it.
$sha256 = (Get-FileHash -Algorithm SHA256 -Path $ApkPath).Hash.ToLowerInvariant()
$feed = [ordered]@{
    version       = $Version
    url           = $url
    file          = $ApkName
    size          = $localSize
    sha256        = $sha256
    releaseDate   = if ($notes -and $notes.releaseDate) { [string]$notes.releaseDate } else { (Get-Date -Format "yyyy-MM-dd") }
    changelogText = if ($notes -and $notes.changelogText) { [string]$notes.changelogText } else { "" }
}
$feedPath = Join-Path $env:TEMP $FeedName
# Raw UTF-8, no BOM: the notes are Arabic, and JSON.parse in the app rejects a BOM.
$utf8NoBomFeed = New-Object System.Text.UTF8Encoding $false
[System.IO.File]::WriteAllText($feedPath, ($feed | ConvertTo-Json -Depth 3), $utf8NoBomFeed)

# no-cache so a phone asking a minute after the release is not handed the previous
# feed by Cloudflare's edge.
npx wrangler r2 object put "$Bucket/$FeedName" --file "$feedPath" --content-type "application/json; charset=utf-8" --cache-control "no-cache" --remote
if ($LASTEXITCODE -ne 0) { throw "Upload failed for $FeedName. The APK is live, but phones will not be told about it until this succeeds - re-run the script." }

Invoke-CloudflarePurge -Urls @("https://$DownloadHost/$FeedName")
$feedUrl  = "https://$DownloadHost/${FeedName}?v=$Version"
$liveFeed = Invoke-RestMethod -Uri (Get-CacheBustedUrl $feedUrl) -Headers $NoCacheHeaders -TimeoutSec 30 -UseBasicParsing
if ($liveFeed.version -ne $Version) { throw "$feedUrl reports version '$($liveFeed.version)', expected $Version - the feed did not update." }
Write-Host "    OK: https://$DownloadHost/$FeedName now offers $Version" -ForegroundColor DarkGray

Write-Host "==> [5/6] Updating daman-website/index.html Android links..." -ForegroundColor Cyan
# Read/write raw UTF-8 without a BOM - index.html has Arabic text, and
# Set-Content's "UTF8" in Windows PowerShell 5.1 always adds one, which shows up
# as a byte-level diff even when nothing else changed.
$html = [System.IO.File]::ReadAllText($WebsiteIndex, [System.Text.Encoding]::UTF8)
# Matches the pre-2026-11-17 name too, so the first release under the new one
# still finds the link that is actually on the page.
$newHtml = $html -replace "https://$DownloadHost/Daman(-Accounting)?_[\d.]+_generic\.apk", $url
# Its own version marker, separate from the Windows .dl-version: the APK is not
# rebuilt for every Windows release and the two numbers drift apart on purpose.
$newHtml = $newHtml -replace '(<span class="dl-apk-version">)[\d.]+(</span>)', "`${1}$Version`${2}"

# Assert the end state rather than trusting the patterns above. When a -replace matches
# nothing - a restyle renames the class, drops the <span>, or moves the label - $newHtml comes
# back byte-identical to $html, and that is indistinguishable from "the page already says
# $Version". A site redesign should fail this release loudly, not silently freeze the download
# page on whatever version it happened to be showing.
foreach ($expected in @("<span class=`"dl-apk-version`">$Version</span>", $url)) {
    if (-not $newHtml.Contains($expected)) {
        throw "index.html does not contain '$expected' after the rewrite - the markers this script edits are no longer on the page in the shape it expects. Fix the page (or the patterns above) before calling APK $Version released."
    }
}

if ($newHtml -eq $html) {
    Write-Host "    No link changed - this checkout already references APK $Version." -ForegroundColor DarkGray
} else {
    $utf8NoBom = New-Object System.Text.UTF8Encoding $false
    [System.IO.File]::WriteAllText($WebsiteIndex, $newHtml, $utf8NoBom)
    Write-Host "    Updated: $WebsiteIndex" -ForegroundColor DarkGray
}

# The public page is built from the REMOTE branch, never from this checkout. A run whose push
# fails leaves a commit that exists only here - and because the file then already carries the
# new version, every later run of that same version took the "nothing changed" path above and
# reported success in green while damansoft.com kept serving the previous build. (That is how
# the 1.7.0 Windows installer went live on dl.damansoft.com while the page stayed on 1.6.8.)
# So reconcile with the remote and verify what is actually published on EVERY run.
Write-Host "==> [6/6] Publishing daman-website..." -ForegroundColor Cyan
$WebsiteDir = Split-Path $WebsiteIndex -Parent
Push-Location $WebsiteDir
try {
    if ($newHtml -ne $html) {
        git add -- index.html
        if ($LASTEXITCODE -ne 0) { throw "git add failed in $WebsiteDir." }

        git commit -m "chore: bump Android app to $Version"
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

    # Blob identity, not a text search: compares the exact index.html bytes the site is built
    # from against the ones this run produced, with no console encoding in the way. It is the
    # one check that tells "pushed" apart from "published".
    $localBlob  = (git rev-parse "HEAD:index.html").Trim()
    $remoteBlob = (git rev-parse "${upstream}:index.html").Trim()
    if ($localBlob -ne $remoteBlob) {
        throw "$upstream's index.html ($remoteBlob) is not the one this run produced ($localBlob) - the public download page would still offer a different version. Inspect $WebsiteDir before calling APK $Version released."
    }

    Write-Host "    $upstream carries APK $Version - GitHub Pages will redeploy shortly." -ForegroundColor DarkGray
}
finally {
    Pop-Location
}

Write-Host ""
Write-Host "==> Done. Android $Version is live on $DownloadHost and on the website's published branch." -ForegroundColor Green
