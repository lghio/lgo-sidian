[CmdletBinding()]
param(
    [switch]$UseCache,
    [switch]$FrontendOnly
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Invoke-DockerCommand {
    param([Parameter(Mandatory)][string[]]$Arguments)

    & docker @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "Docker command failed with exit code ${LASTEXITCODE}: docker $($Arguments -join ' ')"
    }
}

Push-Location -LiteralPath $PSScriptRoot
try {
    $composeFile = Join-Path $PSScriptRoot 'docker-compose.yml'
    if (-not (Test-Path -LiteralPath $composeFile -PathType Leaf)) {
        throw "Local Compose file not found: $composeFile"
    }
    Get-Command docker -ErrorAction Stop | Out-Null

    Write-Host 'Checking Docker Engine and Compose...'
    Invoke-DockerCommand -Arguments @('version', '--format', '{{.Server.Version}}')
    Invoke-DockerCommand -Arguments @('compose', 'version')

    $compose = @('compose', '-f', $composeFile)
    $hostVault = if ($env:LGO_SIDIAN_HOST_VAULT) { $env:LGO_SIDIAN_HOST_VAULT } else { './vault' }
    if ($hostVault -ne './vault' -and -not (Test-Path -LiteralPath $hostVault)) {
        Write-Warning "Configured vault folder does not exist yet: $hostVault"
    }
    Write-Host "Host vault folder: $hostVault -> /app/vault"
    $services = @('app', 'frontend')
    if ($FrontendOnly) {
        $services = @('frontend')
    }
    $buildArguments = $compose + @('build')
    if (-not $UseCache) {
        $buildArguments += '--no-cache'
    }
    Write-Host "Building local LGO Sidian services: $($services -join ', ')"
    Invoke-DockerCommand -Arguments ($buildArguments + $services)

    Write-Host "Starting local LGO Sidian services: $($services -join ', ')"
    $startArguments = $compose + @('up', '-d')
    if ($FrontendOnly) {
        $startArguments += '--no-deps'
    }
    Invoke-DockerCommand -Arguments ($startArguments + $services)
    Invoke-DockerCommand -Arguments ($compose + @('ps', '--all'))

    $containerIds = @(Invoke-DockerCommand -Arguments ($compose + @('ps', '--all', '--quiet', 'app', 'frontend')))
    if ($containerIds.Count -ne 2) {
        throw 'Both app and frontend containers must exist, including in frontend-only mode.'
    }
    foreach ($containerId in $containerIds) {
        $state = & docker inspect --format '{{.State.Status}}' $containerId
        if ($LASTEXITCODE -ne 0 -or $state -ne 'running') {
            throw "Container $containerId is not running (state: $state)."
        }
    }

    $port = if ($env:LGO_SIDIAN_PORT) { $env:LGO_SIDIAN_PORT } else { '3038' }
    $ready = $false
    $lastError = ''
    for ($attempt = 1; $attempt -le 8; $attempt++) {
        try {
            $page = Invoke-WebRequest -Uri "http://localhost:$port/" -UseBasicParsing -TimeoutSec 15
            $health = Invoke-RestMethod -Uri "http://localhost:$port/api/health" -TimeoutSec 15
            if ($page.StatusCode -ne 200 -or $health.status -ne 'ok' -or $health.service -ne 'lgo-sidian') {
                throw 'Unexpected frontend or API health response.'
            }
            $ready = $true
            break
        } catch {
            $lastError = $_.Exception.Message
            Write-Warning "Readiness attempt $attempt/8 failed: $lastError"
            if ($attempt -lt 8) {
                Start-Sleep -Seconds 2
            }
        }
    }
    if (-not $ready) {
        throw "LGO Sidian did not become ready at http://localhost:$port. Last error: $lastError"
    }

    Write-Host ''
    Write-Host "LGO Sidian is ready at http://localhost:$port (frontend HTTP 200, API health ok)."
    Write-Host 'Data volumes and unrelated services were not removed.'
} finally {
    Pop-Location
}
