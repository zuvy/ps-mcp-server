import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { loggedTool } from '../lib/logger.js';
import { WorkspaceContext } from '../lib/workspace.js';
import { repoRoot, otherRepoError } from '../lib/git.js';
import { scaffoldCiWorkflow } from '../lib/ci-template.js';
import { planRelease, executeRelease } from '../lib/release.js';

function requireWorkspace(getWorkspace: () => WorkspaceContext | null): WorkspaceContext {
  const ws = getWorkspace();
  if (!ws) {
    throw new Error(
      'No plugin workspace detected. Set PS_PLUGIN_ROOT to the plugin src directory, or open a folder containing plugin.xml.',
    );
  }
  return ws;
}

function json(value: unknown, isError = false) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }],
    ...(isError ? { isError: true } : {}),
  };
}

export function registerReleaseTools(
  server: McpServer,
  getWorkspace: () => WorkspaceContext | null,
): void {
  // ---- scaffold_ci_workflow -------------------------------------------------

  loggedTool(server,
    'scaffold_ci_workflow',
    'Write .github/workflows/ci.yml into the plugin repo root: a pull request check of plugin.xml, named queries, package XML and the version vs release tags (Python 3, standard library only). Refuses if the plugin workspace is in a different git repo than the one ps-mcp was started in. Writes this one file only. It never commits, and never changes .gitignore or deletes other workflows; it warns about those instead.',
    {
      runsOn: z
        .string()
        .default('self-hosted')
        .describe('GitHub Actions runner label for runs-on (default: self-hosted)'),
      force: z
        .boolean()
        .default(false)
        .describe('Overwrite an existing ci.yml (default: false)'),
    },
    async ({ runsOn, force }) => {
      const ws = requireWorkspace(getWorkspace);
      try {
        const root = repoRoot(ws.artifactsRoot);
        const otherRepo = otherRepoError(root, process.cwd());
        if (otherRepo) return json({ error: otherRepo }, true);
        const result = scaffoldCiWorkflow(root, runsOn, force);
        return json({ success: true, runsOn, ...result });
      } catch (err) {
        return json({ error: err instanceof Error ? err.message : String(err) }, true);
      }
    },
  );

  // ---- release_plugin -------------------------------------------------------

  loggedTool(server,
    'release_plugin',
    'Release the workspace plugin: checks the repo is releasable, packages the zip, PUSHES A GIT TAG v<version> to origin and CREATES A GITHUB RELEASE with the zip attached (gh, generated notes). Refuses if the plugin workspace is in a different git repo than the one ps-mcp was started in (e.g. a stale PS_PLUGIN_ROOT). Dry run by default: only reports the checks and what it would do (it does run git fetch). Pass dryRun: false to release. It never commits and never bumps the version; set the version in a PR with bump_plugin_version first.',
    {
      dryRun: z
        .boolean()
        .default(true)
        .describe('Only check and report (default: true). Pass false to push the tag and create the release.'),
    },
    async ({ dryRun }) => {
      const ws = requireWorkspace(getWorkspace);
      const plan = planRelease(ws, process.cwd());

      if (dryRun) {
        return json({
          ...plan,
          nextStep: plan.ready
            ? 'Call release_plugin with dryRun: false'
            : 'Fix the errors in checks, then run the dry run again.',
        });
      }
      if (!plan.ready) {
        return json({ error: 'Release refused: checks failed', ...plan }, true);
      }
      try {
        const result = await executeRelease(ws, plan);
        return json({ success: true, nameWithOwner: plan.nameWithOwner, ...result });
      } catch (err) {
        return json({ error: `Release failed: ${err instanceof Error ? err.message : err}`, plan }, true);
      }
    },
  );
}
