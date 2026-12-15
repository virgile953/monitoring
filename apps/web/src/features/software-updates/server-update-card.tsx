import type { ServerUpdateSummaryDTO, SoftwareUpdateReleaseDTO } from '@monitoring/protocol'
import { formatBytes, formatDate } from '@monitoring/shared'
import { AlertTriangleIcon, CopyIcon, ExternalLinkIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { ReleaseMarkdown } from './release-markdown'
import { UpdateStatusBadge } from './update-status-badge'

function CodeBlock({ children }: { children: string }) {
  return (
    <div className="relative min-w-0 max-w-full">
      <pre className="overflow-x-auto rounded-md border bg-muted/40 p-3 pr-10 font-mono text-[11px] leading-relaxed">
        {children}
      </pre>
      <Button
        variant="ghost"
        size="icon-sm"
        className="absolute right-1 top-1"
        aria-label="Copy upgrade commands"
        onClick={() => {
          void navigator.clipboard?.writeText(children).then(() => toast.success('Commands copied'))
        }}
      >
        <CopyIcon className="size-3.5" />
      </Button>
    </div>
  )
}

export function UpgradeInstructions({
  server,
  release,
}: {
  server: ServerUpdateSummaryDTO
  release: SoftwareUpdateReleaseDTO | null
}) {
  const version = server.availableVersion ?? 'a verified release'
  const method = server.installationMethod
  if (method === 'docker-compose') {
    return (
      <div className="space-y-2 text-xs">
        <p className="font-medium">Docker Compose upgrade procedure</p>
        <p>
          Verify a SQLite backup. Save MONITORING_IMAGE and MONITORING_VERSION in the existing
          project .env file. Confirm the trusted image digest and keep the same project, Compose
          file and enabled worker profiles. Run from that project with its usual options.
        </p>
        <CodeBlock>{`# Persistent .env setting
${server.availableVersion ? `# MONITORING_VERSION="${server.availableVersion}"` : '# Choose a verified target before continuing'}
docker compose pull
docker compose up -d
docker compose ps`}</CodeBlock>
        <p>Verify /api/v1/ready, the running version, enabled workers and fresh telemetry.</p>
        <p className="text-muted-foreground">
          Persistent database, backups and the verified artifact cache stay in named volumes.
          Operator-supplied artifacts are mounted read-only at /opt/monitoring/artifacts/agent.
          Database migrations run at application startup. Roll back by restoring the pre-upgrade
          backup before starting an older image if a newer migration ran.
        </p>
      </div>
    )
  }
  if (method === 'dokploy') {
    return (
      <div className="space-y-2 text-xs">
        <p className="font-medium">Dokploy upgrade procedure</p>
        <p>
          Target image: select the trusted application image{' '}
          {server.availableVersion ?? 'after verifying a release'} in Dokploy. Keep existing volumes
          and mounts. Redeploy and confirm readiness, installed version and worker health.
        </p>
        <p className="text-muted-foreground">
          The dashboard never executes Dokploy commands and does not require Dokploy credentials or
          Docker socket access. Back up the database first; migrations run when the new container
          starts. Rollback requires restoring the backup when the schema changed.
        </p>
        {server.deploymentAdminUrl ? (
          <Button asChild size="sm" variant="outline">
            <a href={server.deploymentAdminUrl} target="_blank" rel="noreferrer">
              <ExternalLinkIcon /> Open deployment administration
            </a>
          </Button>
        ) : (
          <p className="text-[11px] text-muted-foreground">
            No deployment administration URL is configured (DEPLOYMENT_ADMIN_URL).
          </p>
        )}
      </div>
    )
  }
  if (method === 'native-linux') {
    return (
      <div className="space-y-2 text-xs">
        <p className="font-medium">
          {server.coordinatorManagedUpdates
            ? 'Native Linux coordinator upgrade procedure'
            : 'Native Linux manual upgrade procedure'}
        </p>
        {release?.artifacts.length ? (
          release.artifacts.map((artifact) => (
            <div key={artifact.id} className="rounded-md border p-2 text-[11px] break-all">
              <div>
                {artifact.architecture} archive ·{' '}
                <code className="font-mono">{artifact.artifactName}</code> ·{' '}
                {formatBytes(artifact.sizeBytes)}
              </div>
              <div className="break-all font-mono text-[10px]">sha256 {artifact.checksum}</div>
            </div>
          ))
        ) : (
          <p className="text-muted-foreground">
            No verified native archive is attached to this release yet.
          </p>
        )}
        <p>
          {server.coordinatorManagedUpdates
            ? 'Use the native update coordinator review above to prepare, verify and install the release. The application never receives shell or systemd privileges; the independent coordinator verifies the signed catalog and archive, creates a database backup, activates the release and checks readiness and version. If coordinator staging is unavailable, operator approval or the manual procedure below remains supported.'
            : ''}
          For manual upgrades, verify a database backup and preserve the environment and keys.
          Verify the signed catalog and the archive for this host architecture. Stage it separately.
          Stop enabled workers and the installed server unit. Switch only application files, start
          the server, check /api/v1/ready and the expected version, then start the matching workers.
        </p>
        <p className="text-muted-foreground">
          Native archives are runtime-dependent and require Bun &gt;= 1.3 on the host; they are not
          standalone executables. Migrations run at startup. Restore the pre-upgrade backup before
          starting an older server after a database migration.
        </p>
      </div>
    )
  }
  return (
    <div className="space-y-2 text-xs">
      <Alert>
        <AlertTriangleIcon />
        <AlertTitle>
          Installation method {method === 'development' ? 'is development' : 'is unknown'}
        </AlertTitle>
        <AlertDescription>
          Production upgrade actions are not presented as available. Use your operational deployment
          procedure, pin {version}, back up the database, preserve persistent storage, and review
          migration and rollback notes before replacing the server.
        </AlertDescription>
      </Alert>
      <CodeBlock>{`# Generic development/unknown procedure
# 1. Back up the database.
# 2. Build or pull the target ${version} image/archive.
# 3. Stop the old process, start the new one, verify /api/v1/ready and sign in again.`}</CodeBlock>
    </div>
  )
}

export function ServerUpdateCard({
  server,
  isAdmin,
}: {
  server: ServerUpdateSummaryDTO
  isAdmin: boolean
}) {
  const release = server.availableRelease
  return (
    <div className="min-w-0 space-y-3">
      <Card>
        <CardHeader className="flex-row items-start justify-between gap-2">
          <div>
            <CardTitle className="text-sm">Rackonte Server</CardTitle>
            <CardDescription>
              Review the installed build, release compatibility and recovery requirements.
            </CardDescription>
          </div>
          <UpdateStatusBadge state={server.state} />
        </CardHeader>
        <CardContent className="grid gap-3 text-xs md:grid-cols-2 xl:grid-cols-4">
          <Detail
            label="Installed version"
            value={<span className="font-mono">{server.installedVersion}</span>}
          />
          <Detail
            label="Available version"
            value={<span className="font-mono">{server.availableVersion ?? '—'}</span>}
          />
          <Detail
            label="Installation method"
            value={
              <span>
                {server.installationMethod}
                {server.coordinatorManagedUpdates ? ' · coordinator managed' : ' · manual'}
              </span>
            }
          />
          <Detail label="Release channel" value={server.installedChannel} />
          <Detail
            label="Build commit"
            value={<span className="font-mono">{server.gitCommit ?? 'unknown'}</span>}
          />
          <Detail label="Build timestamp" value={server.buildTimestamp ?? 'development build'} />
          <Detail
            label="API / protocol"
            value={`${server.apiVersion} · agent protocol v${server.agentProtocol.current}`}
          />
          <Detail
            label="Database migration"
            value={
              <span>
                <span className="font-mono">{server.databaseMigration}</span>
                {server.targetDatabaseMigration &&
                server.targetDatabaseMigration !== server.databaseMigration ? (
                  <span className="ml-1 text-amber-600 dark:text-amber-400">
                    → {server.targetDatabaseMigration}
                  </span>
                ) : null}
              </span>
            }
          />
        </CardContent>
      </Card>

      {server.backupRecommended ? (
        <Alert>
          <AlertTriangleIcon />
          <AlertTitle>Backup recommended before upgrading</AlertTitle>
          <AlertDescription>
            Create and verify a SQLite backup before replacing the server. Application rollback
            requires restoring the backup if a newer migration has been applied.
          </AlertDescription>
        </Alert>
      ) : null}

      {server.reasons.length > 0 ? (
        <Alert>
          <AlertTitle>Compatibility notes</AlertTitle>
          <AlertDescription>
            <ul className="list-disc pl-4">
              {server.reasons.map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="grid min-w-0 gap-3 [&>div]:min-w-0 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Release notes &amp; operator actions</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            {release ? (
              <div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant="outline">{release.channel}</Badge>
                  <span className="text-muted-foreground">
                    Published {formatDate(release.publishedAt)}
                  </span>
                </div>
                <div className="mt-2 rounded-md border bg-muted/30 p-2 text-[11px]">
                  <ReleaseMarkdown text={release.notes} />
                </div>
              </div>
            ) : (
              <p className="text-muted-foreground">No compatible server release is available.</p>
            )}
            {server.operatorActions.length > 0 ? (
              <div>
                <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
                  Required operator actions
                </div>
                <ul className="mt-1 list-disc space-y-1 pl-4">
                  {server.operatorActions.map((action) => (
                    <li key={action}>{action}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            {server.rollbackNotes ? (
              <div>
                <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
                  Rollback considerations
                </div>
                <div className="mt-1 text-muted-foreground">
                  <ReleaseMarkdown text={server.rollbackNotes} />
                </div>
              </div>
            ) : null}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Installation-specific instructions</CardTitle>
            <CardDescription>
              {isAdmin
                ? 'Review and copy these commands manually; nothing executes from the dashboard.'
                : 'Read-only administrator guidance.'}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <UpgradeInstructions server={server} release={release} />
          </CardContent>
        </Card>
      </div>
    </div>
  )
}

function Detail({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className="mt-0.5 break-words">{value}</div>
    </div>
  )
}
