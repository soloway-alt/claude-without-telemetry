# Proxy-independent check (Windows): records every TCP connection opened by the Claude Code
# process and its child processes while it runs. Started by run.mjs --watch.
#
# Through the proxy, the only remote address should be 127.0.0.1 (the proxy itself).
# Anything else means traffic that bypassed the proxy and that the proxy log cannot show.
# Without the proxy (--noproxy), the list shows the real servers contacted.
#
# Limitations: it polls the connection table several times per second, so a connection that
# opens and closes between two polls can be missed; long runs make this unlikely. It sees TCP
# only, and it stops when the Claude Code process exits.
param([string]$PidFile, [string]$OutFile)

$root = 0
$deadline = (Get-Date).AddSeconds(60)
while ($root -eq 0) {
  if ((Get-Date) -gt $deadline) { 'WATCHER FAILED: no process id' | Set-Content $OutFile; exit 1 }
  if (Test-Path $PidFile) { [void][int]::TryParse((Get-Content $PidFile -Raw), [ref]$root) }
  if ($root -eq 0) { Start-Sleep -Milliseconds 10 }
}
if ($root -lt 0) { 'WATCHER FAILED: Claude Code did not start' | Set-Content $OutFile; exit 1 }

$seen = @{}
$pids = @($root)
$polls = 0
$maxProcesses = 1
while (Get-Process -Id $root -ErrorAction SilentlyContinue) {
  if ($polls % 5 -eq 0) {
    # Refresh the process tree: the root process and all of its descendants.
    $all = Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId
    $tree = [System.Collections.Generic.HashSet[int]]::new()
    [void]$tree.Add($root)
    do {
      $added = $false
      foreach ($p in $all) {
        if ($tree.Contains([int]$p.ParentProcessId) -and $tree.Add([int]$p.ProcessId)) { $added = $true }
      }
    } while ($added)
    $pids = @($tree)
    if ($pids.Count -gt $maxProcesses) { $maxProcesses = $pids.Count }
  }
  $polls++
  foreach ($c in (Get-NetTCPConnection -OwningProcess $pids -ErrorAction SilentlyContinue)) {
    if ($c.RemoteAddress -in '0.0.0.0', '::') { continue }  # listening sockets
    $seen["$($c.RemoteAddress):$($c.RemotePort)"] = $true
  }
}
# processes = the largest number of processes in the tree at any time (Claude Code plus the shells it started)
@($seen.Keys | Sort-Object) + "polls=$polls processes=$maxProcesses" | Set-Content $OutFile
