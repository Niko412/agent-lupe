# Agent Lupe collector (Windows PowerShell 5.1+). Run as `powershell -NoProfile -Command -` over ssh, with the
# $AL_* parameter header written in front of it.
# Read-only: it only reads the config folder's projects\*\*.jsonl, projects\*\*\subagents\agent-*.jsonl and
# sessions\<digits>.json, opened with FileShare ReadWrite, Delete so it never blocks Claude Code. Its state is in memory.
# One frame per line on stdout: HELLO, CLOCK, FILE, RESET, DATA, STATUS, GONE, END, ERR. Paths and payloads are base64.
# The script loops until stdout closes (the ssh connection dropped).
# PowerShell reads a script from stdin one block at a time and runs a multi-line block only after a blank line,
# so a blank line follows each top-level block below and none appears inside one.
if ($null -eq $AL_WINDOW) { $AL_WINDOW = 60 }
if ($null -eq $AL_TAIL) { $AL_TAIL = 2097152 }
if ($null -eq $AL_MAXLINE) { $AL_MAXLINE = 4194304 }
if ($null -eq $AL_INTERVAL) { $AL_INTERVAL = 3 }
if ($null -eq $AL_EXCLUDE) { $AL_EXCLUDE = @() }
$AL_CHUNK = 196608
$ErrorActionPreference = 'Continue'
$out = New-Object System.IO.StreamWriter([Console]::OpenStandardOutput(), (New-Object System.Text.UTF8Encoding($false)))
$out.NewLine = "`n"
$out.AutoFlush = $true
$epoch = New-Object DateTime 1970, 1, 1, 0, 0, 0, ([DateTimeKind]::Utc)
if ($env:CLAUDE_CONFIG_DIR) { $cfg = $env:CLAUDE_CONFIG_DIR } else { $cfg = Join-Path $env:USERPROFILE '.claude' }
$state = @{}
$pids = @{}
function ConvertTo-B64([string]$s) { [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($s)) }
function Get-EpochMs([DateTime]$t) { [long][Math]::Floor(($t.ToUniversalTime() - $epoch).TotalMilliseconds) }
function Send-File($fi, [long]$cutoff, $seen) {
  if (($fi.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { return }
  if ($fi.Extension -cne '.jsonl') { return }
  $path = $fi.FullName
  $fi.Refresh()
  $size = [long]$fi.Length
  $mtime = Get-EpochMs $fi.LastWriteTimeUtc
  $tailStart = [Math]::Max([long]0, $size - [long]$AL_TAIL)
  $reset = $false
  if ($state.ContainsKey($path)) {
    $seen[$path] = $true
    $off = [long]$state[$path]
    if ($size -eq $off) { return }
    if ($size -lt $off) { $reset = $true; $start = $tailStart } else { $start = $off }
  } else {
    if ($mtime -lt $cutoff) { return }
    $start = $tailStart
  }
  try { $fs = [IO.File]::Open($path, 'Open', 'Read', 'ReadWrite, Delete') } catch { return }
  try {
    $enc = ConvertTo-B64 $path
    $out.WriteLine("FILE $enc $size $mtime")
    if ($reset) { $out.WriteLine("RESET $enc") }
    $pos = $start
    $buf = New-Object byte[] $AL_CHUNK
    while ($pos -lt $size) {
      $want = [int][Math]::Min([long]$AL_CHUNK, $size - $pos)
      try { $fs.Position = $pos; $n = $fs.Read($buf, 0, $want) } catch { $n = 0 }
      if ($n -le 0) { break }
      $out.WriteLine('DATA ' + $enc + ' ' + $pos + ' ' + [Convert]::ToBase64String($buf, 0, $n))
      $pos += $n
    }
    $state[$path] = $pos
    $seen[$path] = $true
  } finally {
    $fs.Dispose()
  }
}

function Send-Statuses {
  $cur = @{}
  $dir = Join-Path $cfg 'sessions'
  if (Test-Path -LiteralPath $dir -PathType Container) {
    foreach ($fi in @(Get-ChildItem -LiteralPath $dir -Filter '*.json' -File -Force -ErrorAction SilentlyContinue)) {
      if ($fi.Name -cnotmatch '^[1-9]\d*\.json$') { continue }
      if (($fi.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { continue }
      $id = $fi.Name.Substring(0, $fi.Name.Length - 5)
      if ($id.Length -gt 10) { continue }
      try {
        $sf = [IO.File]::Open($fi.FullName, 'Open', 'Read', 'ReadWrite, Delete')
        try {
          $b = New-Object byte[] 65536
          $n = $sf.Read($b, 0, $b.Length)
        } finally { $sf.Dispose() }
      } catch { continue }
      $alive = 0
      if ([long]$id -le [int]::MaxValue -and (Get-Process -Id ([int]$id) -ErrorAction SilentlyContinue)) { $alive = 1 }
      $out.WriteLine('STATUS ' + $id + ' ' + $alive + ' ' + [Convert]::ToBase64String($b, 0, $n))
      $cur[$id] = $true
    }
  }
  foreach ($k in @($pids.Keys)) {
    if (-not $cur.ContainsKey($k)) { $out.WriteLine("GONE $k"); $pids.Remove($k) }
  }
  foreach ($k in $cur.Keys) { $pids[$k] = $true }
}

function Invoke-Cycle {
  $now = Get-EpochMs ([DateTime]::UtcNow)
  $out.WriteLine("CLOCK $now")
  $cutoff = $now - [long]$AL_WINDOW * 60000
  $seen = @{}
  $projects = Join-Path $cfg 'projects'
  if (Test-Path -LiteralPath $projects -PathType Container) {
    foreach ($d in @(Get-ChildItem -LiteralPath $projects -Directory -Force -ErrorAction SilentlyContinue)) {
      if ($AL_EXCLUDE -contains $d.Name) { continue }
      $files = @(Get-ChildItem -LiteralPath $d.FullName -Filter '*.jsonl' -File -Force -ErrorAction SilentlyContinue)
      foreach ($sd in @(Get-ChildItem -LiteralPath $d.FullName -Directory -Force -ErrorAction SilentlyContinue)) {
        $sub = Join-Path $sd.FullName 'subagents'
        if (Test-Path -LiteralPath $sub -PathType Container) {
          $files += @(Get-ChildItem -LiteralPath $sub -Filter 'agent-*.jsonl' -File -Force -ErrorAction SilentlyContinue)
        }
      }
      foreach ($fi in $files) {
        try { Send-File $fi $cutoff $seen } catch [System.IO.IOException], [System.UnauthorizedAccessException] { }
      }
    }
  }
  foreach ($k in @($state.Keys)) { if (-not $seen.ContainsKey($k)) { $state.Remove($k) } }
  Send-Statuses
  $out.WriteLine('END')
}

$out.WriteLine('HELLO 1 windows')
try {
  while ($true) {
    try { Invoke-Cycle } catch { $out.WriteLine('ERR ' + (ConvertTo-B64 $_.Exception.Message)) }
    Start-Sleep -Milliseconds ([int]([double]$AL_INTERVAL * 1000))
  }
} catch { exit 0 }

) { continue }
      if (($fi.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { continue }
      $id = $fi.Name.Substring(0, $fi.Name.Length - 5)
      if ($id.Length -gt 10 -or [long]$id -le 0) { continue }
      try {
        $sf = [IO.File]::Open($fi.FullName, 'Open', 'Read', 'ReadWrite, Delete')
        try {
          $b = New-Object byte[] 65536
          $n = $sf.Read($b, 0, $b.Length)
        } finally { $sf.Dispose() }
      } catch { continue }
      $alive = 0
      if (Get-Process -Id ([int]$id) -ErrorAction SilentlyContinue) { $alive = 1 }
      $out.WriteLine('STATUS ' + $id + ' ' + $alive + ' ' + [Convert]::ToBase64String($b, 0, $n))
      $cur[$id] = $true
    }
  }
  foreach ($k in @($pids.Keys)) {
    if (-not $cur.ContainsKey($k)) { $out.WriteLine("GONE $k"); $pids.Remove($k) }
  }
  foreach ($k in $cur.Keys) { $pids[$k] = $true }
}

function Invoke-Cycle {
  $now = Get-EpochMs ([DateTime]::UtcNow)
  $out.WriteLine("CLOCK $now")
  $cutoff = $now - [long]$AL_WINDOW * 60000
  $seen = @{}
  $projects = Join-Path $cfg 'projects'
  if (Test-Path -LiteralPath $projects -PathType Container) {
    foreach ($d in @(Get-ChildItem -LiteralPath $projects -Directory -Force -ErrorAction SilentlyContinue)) {
      if ($AL_EXCLUDE -contains $d.Name) { continue }
      $files = @(Get-ChildItem -LiteralPath $d.FullName -Filter '*.jsonl' -File -Force -ErrorAction SilentlyContinue)
      foreach ($sd in @(Get-ChildItem -LiteralPath $d.FullName -Directory -Force -ErrorAction SilentlyContinue)) {
        $sub = Join-Path $sd.FullName 'subagents'
        if (Test-Path -LiteralPath $sub -PathType Container) {
          $files += @(Get-ChildItem -LiteralPath $sub -Filter 'agent-*.jsonl' -File -Force -ErrorAction SilentlyContinue)
        }
      }
      foreach ($fi in $files) { Send-File $fi $cutoff $seen }
    }
  }
  foreach ($k in @($state.Keys)) { if (-not $seen.ContainsKey($k)) { $state.Remove($k) } }
  Send-Statuses
  $out.WriteLine('END')
}

$out.WriteLine('HELLO 1 windows')
try {
  while ($true) {
    try { Invoke-Cycle } catch { $out.WriteLine('ERR ' + (ConvertTo-B64 $_.Exception.Message)) }
    Start-Sleep -Milliseconds ([int]([double]$AL_INTERVAL * 1000))
  }
} catch { exit 0 }

