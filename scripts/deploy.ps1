# Deploy the production build to the piano server.
#
# Usage
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/deploy.ps1                 # fast tests, build, upload what changed, switch, verify
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/deploy.ps1 -FullTests      # also run the library tests (about 10 minutes)
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/deploy.ps1 -SkipTests      # build without running vitest first
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/deploy.ps1 -SkipBuild      # deploy the dist that is already on disk
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/deploy.ps1 -DryRun         # test, build and package; reads the server's file list, changes nothing
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/deploy.ps1 -Rollback       # put the previous site back and recreate the container
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/deploy.ps1 -Target aliyun_cd -SiteUrl https://piano.erosus.bond:8444
#
# The server keeps /opt/note-by-note/site bind mounted at /usr/share/nginx/html in
# the note-by-note nginx container, and Caddy serves that container at the piano
# host. A deploy compares the MD5 of every file in dist with the live site and
# uploads only the files that differ, so the 28 MB wasm, the scores and the samples
# travel only when they change. The server copies the live site to site.new, lays
# the changed files over it, removes the files dist no longer has, checks every file
# against the local list, and only then switches. The homr and OCR weights are never
# uploaded; the switch moves the ones on the server into the new directory. The
# container is recreated rather than restarted, because a bind mount keeps a stale
# inode to a directory that has been replaced.
#
# The same package carries server/nginx.conf and server/api.mjs, the practice data
# collector. nginx must accept the config before anything is switched. Takes live in
# /opt/note-by-note/data, which no deploy or rollback touches.

#Requires -Version 5.1

[CmdletBinding()]
param(
    [string]$Target = 'aliyun_cd',
    [string]$RemoteDir = '/opt/note-by-note',
    [string]$SiteUrl = 'https://piano.erosus.bond:8444',
    [switch]$FullTests,
    [switch]$SkipTests,
    [switch]$SkipBuild,
    [switch]$KeepPackage,
    [switch]$DryRun,
    [switch]$Rollback
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repo = Split-Path -Parent $PSScriptRoot
$dist = Join-Path $repo 'dist'
$container = 'note-by-note'
$network = 'web'
# These parse and engrave the whole library and take about ten minutes; the rest of the suite takes seconds.
$libraryTests = @('src/score/libraryExpression.test.ts', 'src/score/libraryMap.test.ts')
$utf8 = New-Object Text.UTF8Encoding $false
$clock = [Diagnostics.Stopwatch]::StartNew()

function Write-Step([string]$Text) {
    Write-Host ''
    Write-Host ("==> {0}  [{1:N0}s]" -f $Text, $clock.Elapsed.TotalSeconds) -ForegroundColor Cyan
}

function Invoke-Remote {
    # Send a whole script over stdin, base64 wrapped, so its quoting stays intact.
    # Returns the output lines when -Capture is set, and prints them otherwise.
    param([Parameter(Mandatory)][string]$ScriptText, [switch]$Capture)
    $b64 = [Convert]::ToBase64String($utf8.GetBytes($ScriptText.Replace("`r`n", "`n")))
    $out = @(ssh -o BatchMode=yes $Target "echo $b64 | base64 -d | bash -s")
    $code = $LASTEXITCODE
    if ($Capture) {
        if ($code -ne 0) { throw "remote script failed with exit code $code" }
        return $out
    }
    $out | ForEach-Object { Write-Host $_ }
    if ($code -ne 0) { throw "remote script failed with exit code $code" }
}

function Write-Lines([string]$Path, [string[]]$Lines) {
    # LF and no BOM, because bash and md5sum read these files on the server.
    $text = if ($Lines.Count -gt 0) { ($Lines -join "`n") + "`n" } else { '' }
    [IO.File]::WriteAllText($Path, $text, $utf8)
}

foreach ($cmd in 'ssh', 'scp', 'tar', 'npm', 'npx', 'git') {
    if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) {
        throw "the command '$cmd' is not on PATH"
    }
}

if ($Rollback) {
    Write-Step "Rolling $Target back to the previous site"
    $script = @'
set -euo pipefail
B=__REMOTE_DIR__
C=__CONTAINER__
N=__NETWORK__
if [ ! -d "$B/site.old" ]; then
    echo "there is no $B/site.old to roll back to"
    exit 1
fi
ts=$(date +%Y%m%d-%H%M%S)
mv "$B/site" "$B/site.bad-$ts"
mv "$B/site.old" "$B/site"
docker rm -f "$C" >/dev/null 2>&1 || true
docker run -d --name "$C" --restart unless-stopped --network "$N" \
    -v "$B/site:/usr/share/nginx/html:ro" \
    -v "$B/nginx.conf:/etc/nginx/conf.d/default.conf:ro" nginx:alpine >/dev/null
sleep 2
docker ps --filter "name=$C" --format '{{.Names}} {{.Status}}'
grep -o 'assets/index-[^"]*\.js' "$B/site/index.html"
echo "the replaced directory is $B/site.bad-$ts"
'@
    $script = $script.Replace('__REMOTE_DIR__', $RemoteDir).
        Replace('__CONTAINER__', $container).
        Replace('__NETWORK__', $network)
    Invoke-Remote -ScriptText $script
    Write-Step 'Done'
    return
}

Write-Step "Checking the working tree"
$branch = (git -C $repo rev-parse --abbrev-ref HEAD).Trim()
$head = (git -C $repo rev-parse --short HEAD).Trim()
$commits = @(git -C $repo log -2 --format='%h %s')
$dirty = @(git -C $repo status --porcelain --untracked-files=no)
if ($dirty.Count -gt 0) {
    Write-Warning 'the build would include uncommitted changes; the commit in the log will be approximate'
    $dirty | Select-Object -First 15 | ForEach-Object { Write-Host "    $_" -ForegroundColor DarkYellow }
    if ($dirty.Count -gt 15) { Write-Host "    ... and $($dirty.Count - 15) more" -ForegroundColor DarkYellow }
}
Write-Host "branch $branch at $head"

if (-not $SkipTests) {
    Push-Location $repo
    try {
        if ($FullTests) {
            Write-Step 'Running the whole test suite, library included'
            npm test
        }
        else {
            Write-Step 'Running the test suite without the library tests (-FullTests runs them)'
            $exclude = $libraryTests | ForEach-Object { '--exclude'; $_ }
            npx vitest run @exclude
        }
        if ($LASTEXITCODE -ne 0) { throw 'tests failed' }
        node --test server/api.test.mjs
        if ($LASTEXITCODE -ne 0) { throw 'the collector test failed' }
    }
    finally { Pop-Location }
}

if (-not $SkipBuild) {
    Write-Step 'Building (tsc -b && vite build)'
    Push-Location $repo
    try {
        npm run build
        if ($LASTEXITCODE -ne 0) { throw 'npm run build failed' }
    }
    finally { Pop-Location }
}

if (-not (Test-Path (Join-Path $dist 'index.html'))) {
    throw "there is no $dist/index.html; run without -SkipBuild"
}
$indexHtml = Get-Content (Join-Path $dist 'index.html') -Raw
if ($indexHtml -notmatch 'assets/(index-[^"]+\.js)') {
    throw "cannot find the main bundle in $dist/index.html"
}
$bundle = $Matches[1]

Write-Step 'Reading the live site''s file list'
$remoteScript = @'
set -euo pipefail
B=__REMOTE_DIR__
if [ -d "$B/site" ]; then
    cd "$B/site"
    find . -type f ! -path './models/*' -exec md5sum {} +
fi
last=$(ls "$B"/deploy*.tgz 2>/dev/null | sed -E 's/.*deploy([0-9]+)\.tgz$/\1/' | sort -n | tail -1)
echo "#last ${last:-0}"
'@
$remoteLines = Invoke-Remote -Capture -ScriptText $remoteScript.Replace('__REMOTE_DIR__', $RemoteDir)
$remote = @{}
$lastNumber = 0
foreach ($line in $remoteLines) {
    if ($line -match '^#last (\d+)$') { $lastNumber = [int]$Matches[1] }
    elseif ($line -match '^([0-9a-f]{32})  (\./.+)$') { $remote[$Matches[2]] = $Matches[1] }
}
Write-Host "the live site has $($remote.Count) files"

Write-Step 'Comparing with dist'
$distFull = (Get-Item -LiteralPath $dist).FullName.TrimEnd('\')
$local = @{}
Get-ChildItem -LiteralPath $distFull -Recurse -File |
    Where-Object { $_.FullName -notlike "$distFull\models\*" } |
    Get-FileHash -Algorithm MD5 |
    ForEach-Object { $local['./' + $_.Path.Substring($distFull.Length + 1).Replace('\', '/')] = $_.Hash.ToLowerInvariant() }
$changed = @($local.Keys | Where-Object { $remote[$_] -ne $local[$_] } | Sort-Object)
$deleted = @($remote.Keys | Where-Object { -not $local.ContainsKey($_) } | Sort-Object)
$changedBytes = ($changed | ForEach-Object { (Get-Item -LiteralPath (Join-Path $distFull $_.Substring(2))).Length } | Measure-Object -Sum).Sum
Write-Host ("{0} of {1} files changed ({2:N1} MB), {3} removed" -f $changed.Count, $local.Count, ($changedBytes / 1MB), $deleted.Count)
$changed | Select-Object -First 12 | ForEach-Object { Write-Host "    + $_" }
if ($changed.Count -gt 12) { Write-Host "    ... and $($changed.Count - 12) more" }

$packageName = if ($DryRun) { 'deploy-draft.tgz' } else { "deploy$($lastNumber + 1).tgz" }
$packagePath = Join-Path $repo $packageName
Write-Step "Packaging the changes into $packageName"
$staging = Join-Path ([IO.Path]::GetTempPath()) "nbn-deploy-$PID"
if (Test-Path $staging) { Remove-Item -Recurse -Force $staging }
New-Item -ItemType Directory -Force (Join-Path $staging 'dist'), (Join-Path $staging 'server') | Out-Null
try {
    foreach ($rel in $changed) {
        $to = Join-Path (Join-Path $staging 'dist') $rel.Substring(2)
        New-Item -ItemType Directory -Force (Split-Path -Parent $to) | Out-Null
        Copy-Item -LiteralPath (Join-Path $distFull $rel.Substring(2)) -Destination $to
    }
    Copy-Item (Join-Path $repo 'server/nginx.conf'), (Join-Path $repo 'server/api.mjs') (Join-Path $staging 'server')
    Write-Lines (Join-Path $staging 'manifest.md5') @($local.Keys | Sort-Object | ForEach-Object { "$($local[$_])  $_" })
    Write-Lines (Join-Path $staging 'deleted.txt') $deleted
    tar -czf $packagePath -C $staging .
    if ($LASTEXITCODE -ne 0) { throw 'tar failed' }
}
finally { Remove-Item -Recurse -Force $staging }
$packageSize = '{0:N1} MB' -f ((Get-Item $packagePath).Length / 1MB)
Write-Host "packaged $packageSize"

if ($DryRun) {
    Write-Step 'Dry run: stopping before anything is uploaded'
    Write-Host "the package is at $packagePath"
    return
}

$remotePackage = "$RemoteDir/$packageName"
Write-Step "Uploading to ${Target}:$remotePackage"
scp -q -o BatchMode=yes $packagePath "${Target}:$remotePackage"
if ($LASTEXITCODE -ne 0) { throw 'scp failed' }
$packageHash = (Get-FileHash $packagePath -Algorithm MD5).Hash.ToLowerInvariant()

$logText = @"
deployed: $(Get-Date -Format 'yyyy-MM-dd HH:mm')
source: branch $branch @ $head
commits: $($commits -join "`n         ")
build: $bundle
package: $packageName ($packageSize, $($changed.Count) changed and $($deleted.Count) removed of $($local.Count) files; models carried over)
procedure: site -> site.new copy, changes laid over, every file checked against manifest.md5 -> site, site -> site.old, site.old -> site.old2
container: note-by-note recreated (bind mount keeps a stale inode to the replaced dir); note-by-note-api recreated
rollback: mv site site.bad && mv site.old site && docker rm -f note-by-note && docker run -d --name note-by-note --restart unless-stopped --network $network -v $RemoteDir/site:/usr/share/nginx/html:ro -v $RemoteDir/nginx.conf:/etc/nginx/conf.d/default.conf:ro nginx:alpine
"@
$logB64 = [Convert]::ToBase64String($utf8.GetBytes($logText.Replace("`r`n", "`n") + "`n"))

Write-Step 'Assembling site.new, switching, and verifying'
$script = @'
set -euo pipefail
B=__REMOTE_DIR__
C=__CONTAINER__
N=__NETWORK__
P=__PACKAGE__
PH=__PACKAGE_HASH__
L=__LOG_B64__
U=__URL__
BUNDLE=__BUNDLE__
cd "$B"
echo "$PH  $P" | md5sum -c --quiet -
rm -rf incoming site.new
mkdir incoming site.new
tar -xzf "$P" -C incoming
docker run --rm --entrypoint nginx -v "$B/incoming/server/nginx.conf:/etc/nginx/conf.d/default.conf:ro" nginx:alpine -t -q
if [ -d site ]; then rsync -a --exclude=/models site/ site.new/; fi
cp -a incoming/dist/. site.new/
while IFS= read -r f; do
    if [ -n "$f" ]; then rm -f "site.new/$f"; fi
done < incoming/deleted.txt
(cd site.new && md5sum -c --quiet ../incoming/manifest.md5)
grep -q "assets/$BUNDLE" site.new/index.html
echo "$L" | base64 -d > "${P%.tgz}.log"
echo "site.new matches dist"

if [ -f nginx.conf ]; then cp nginx.conf nginx.conf.prev; fi
cp incoming/server/nginx.conf nginx.conf
cp incoming/server/api.mjs api.mjs
mkdir -p data
docker rm -f "$C-api" >/dev/null 2>&1 || true
docker run -d --name "$C-api" --restart unless-stopped --network "$N" \
    -v "$B/api.mjs:/app/api.mjs:ro" -v "$B/data:/data" \
    node:24-alpine node --no-warnings /app/api.mjs >/dev/null

# ponytail: models are optional now (OCR not deployed on aliyun_cd); carry over only if present
if [ -d site/models ]; then mv site/models site.new/models; fi
rm -rf site.old2
if [ -d site.old ]; then mv site.old site.old2; fi
if [ -d site ]; then mv site site.old; fi
mv site.new site
docker rm -f "$C" >/dev/null 2>&1 || true
docker run -d --name "$C" --restart unless-stopped --network "$N" \
    -v "$B/site:/usr/share/nginx/html:ro" \
    -v "$B/nginx.conf:/etc/nginx/conf.d/default.conf:ro" nginx:alpine >/dev/null
rm -rf incoming
# Keep the ten newest packages; the logs stay.
ls deploy*.tgz 2>/dev/null | sed -E 's/^deploy([0-9]+)\.tgz$/\1 &/' | sort -n | head -n -10 | cut -d' ' -f2 | xargs -r rm -f

# Check this server itself, not whatever public DNS points at (it may still be the old host).
H=${U#https://}; H=${H%%/*}
case $H in *:*) ;; *) H=$H:443 ;; esac
curl() { command curl --resolve "$H:127.0.0.1" "$@"; }
for i in $(seq 1 20); do
    if curl -sf -o /dev/null "$U/" && curl -sf -o /dev/null "$U/api/health"; then break; fi
    sleep 0.5
done
docker ps --filter "name=$C" --format '{{.Names}} {{.Status}}'
curl -sI "$U/" | grep -iE "HTTP/|cross-origin"
curl -s -o /dev/null -w "bundle %{http_code} %{size_download}\n" "$U/assets/$BUNDLE"
curl -s -o /dev/null -w "manifest %{http_code}\n" "$U/pieces/manifest.json"
curl -s -o /dev/null -w "api %{http_code}\n" "$U/api/health"
test "$(curl -s -o /dev/null -w '%{http_code}' "$U/assets/$BUNDLE")" = 200
test "$(curl -s -o /dev/null -w '%{http_code}' "$U/api/health")" = 200
du -sh site
'@
$script = $script.Replace('__REMOTE_DIR__', $RemoteDir).
    Replace('__CONTAINER__', $container).
    Replace('__NETWORK__', $network).
    Replace('__PACKAGE__', $packageName).
    Replace('__PACKAGE_HASH__', $packageHash).
    Replace('__LOG_B64__', $logB64).
    Replace('__URL__', $SiteUrl).
    Replace('__BUNDLE__', $bundle)
try {
    Invoke-Remote -ScriptText $script
}
catch {
    Write-Warning 'the deploy stopped on the server. If it stopped before the switch the live site is untouched; otherwise recover with:'
    Write-Host "    powershell -NoProfile -ExecutionPolicy Bypass -File scripts/deploy.ps1 -Rollback" -ForegroundColor Yellow
    throw
}

if (-not $KeepPackage) {
    Remove-Item $packagePath -Force
}

Write-Step "Deployed $bundle from $branch @ $head to $SiteUrl"
