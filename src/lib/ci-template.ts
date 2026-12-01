import fs from 'fs';
import path from 'path';
import { knownArtifactDirs } from './packager.js';
import { Runner, execRunner } from './git.js';

/**
 * Standalone Python 3 (standard library only) copy of the plugin checks in
 * validateForPackage(), plus a few CI-only checks (strict X.Y.Z version,
 * every .xml in the package dirs well-formed, version vs release tags).
 * Runs from the repo root. src/tests/ci-template.test.ts keeps it in step
 * with validateForPackage().
 */
export const CHECK_SCRIPT = String.raw`import os, re, subprocess, sys
import xml.etree.ElementTree as ET

KNOWN_DIRS = ${JSON.stringify(knownArtifactDirs)}
NS = "http://plugin.powerschool.pearson.com"
errors = []

def error(msg, f=None):
    print("::error file=%s::%s" % (f, msg) if f else "::error::%s" % msg)
    errors.append(msg)

def local(tag):
    return tag.rsplit("}", 1)[-1]

def child(el, name):
    if el is None:
        return None
    return next((c for c in el if local(c.tag) == name), None)

def parse(path):
    try:
        return ET.parse(path).getroot()
    except ET.ParseError as e:
        error("%s: parse error: %s" % (os.path.basename(path), e), path)
        return None

root = "src" if os.path.isfile("src/plugin.xml") else "." if os.path.isfile("plugin.xml") else None
if root is None:
    error("plugin.xml not found in src/ or the repo root")
    sys.exit(1)

# 1. plugin.xml
plugin_xml = os.path.join(root, "plugin.xml")
plugin = parse(plugin_xml)
if plugin is None:
    sys.exit(1)
with open(plugin_xml, encoding="utf-8") as fh:
    if NS not in fh.read():
        error('plugin.xml namespace must be "%s"' % NS, plugin_xml)
publisher = child(plugin, "publisher")
if publisher is None or not publisher.get("name"):
    error("<publisher name> is missing", plugin_xml)
contact = child(publisher, "contact")
if contact is None or not contact.get("email"):
    error("<contact email> is missing", plugin_xml)
name = plugin.get("name")
if not name:
    error("<plugin name> attribute is missing", plugin_xml)
elif len(name) > 40:
    error("Plugin name is %d chars (max 40)" % len(name), plugin_xml)
version = plugin.get("version")
if not version:
    error("<plugin version> attribute is missing", plugin_xml)
elif not re.match(r"^\d+\.\d+\.\d+$", version):
    error('Version "%s" must be X.Y.Z' % version, plugin_xml)
    version = None

# 2. Named queries: well-formed, names unique
queries_dir = os.path.join(root, "queries_root")
counts = {}
if os.path.isdir(queries_dir):
    for f in sorted(os.listdir(queries_dir)):
        if f.endswith(".named_queries.xml"):
            el = parse(os.path.join(queries_dir, f))
            for q in [] if el is None else el.iter():
                if local(q.tag) == "query":
                    counts[q.get("name", "")] = counts.get(q.get("name", ""), 0) + 1
for qname, n in sorted(counts.items()):
    if n > 1:
        error('Duplicate query name "%s" appears %d times' % (qname, n))

# 3. Every other .xml in the package dirs is well-formed
for d in KNOWN_DIRS:
    for dirpath, _, files in os.walk(os.path.join(root, d)):
        for f in sorted(files):
            if f.endswith(".xml") and not (dirpath == queries_dir and f.endswith(".named_queries.xml")):
                parse(os.path.join(dirpath, f))

# 4. Version vs release tags (pull requests only)
if version and os.environ.get("GITHUB_EVENT_NAME") == "pull_request":
    tags = subprocess.run(["git", "tag", "-l", "v*"], capture_output=True, text=True).stdout.split()
    released = [tuple(map(int, t[1:].split("."))) for t in tags if re.match(r"^v\d+\.\d+\.\d+$", t)]
    current = tuple(map(int, version.split(".")))
    if released and current < max(released):
        error("Version %s is lower than the latest release v%s; PowerSchool won't install it over the newer one."
              % (version, ".".join(map(str, max(released)))), plugin_xml)
    elif current in released:
        print("::notice::Version %s is already released; bump it in this PR if it should be released." % version)

if errors:
    sys.exit(1)
print("Plugin checks passed.")
`;

/** The .github/workflows/ci.yml written by scaffold_ci_workflow. */
export function renderCiWorkflow(runsOn: string): string {
  const script = CHECK_SCRIPT.trimEnd()
    .split('\n')
    .map((l) => (l ? '          ' + l : ''))
    .join('\n');
  return `# Written by ps-mcp scaffold_ci_workflow. Checks only; releases use ps-mcp release_plugin.
name: CI

on:
  pull_request:
  push:
  workflow_dispatch:

jobs:
  check:
    # Pushes run only on the repo's default branch.
    if: github.event_name != 'push' || github.ref_name == github.event.repository.default_branch
    runs-on: ${JSON.stringify(runsOn)}
    steps:
      - uses: actions/checkout@v5
        with:
          fetch-depth: 0
      - name: Check plugin
        run: |
          python3 - <<'PY'
${script}
          PY
`;
}

export interface ScaffoldResult {
  path: string;
  warnings: string[];
}

/**
 * Write .github/workflows/ci.yml into repoRoot. Throws if it exists and !force.
 * Never edits .gitignore or deletes files; returns warnings about them instead.
 */
export function scaffoldCiWorkflow(
  repoRoot: string,
  runsOn: string,
  force: boolean,
  run: Runner = execRunner,
): ScaffoldResult {
  const rel = '.github/workflows/ci.yml';
  const target = path.join(repoRoot, rel);
  if (fs.existsSync(target) && !force) {
    throw new Error(`${target} already exists. Pass force: true to overwrite it.`);
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, renderCiWorkflow(runsOn));

  const warnings: string[] = [];
  try {
    const rule = run('git', ['check-ignore', '-v', rel], repoRoot);
    warnings.push(`${rel} is git-ignored (${rule}). Add "!.github/" to this repo's .gitignore so it can be committed.`);
  } catch {
    // exit 1: not ignored
  }
  for (const old of ['.github/workflows/release.yml', 'scripts/github_release.py']) {
    if (fs.existsSync(path.join(repoRoot, old))) {
      warnings.push(`${old} isn't needed with release_plugin and can be removed.`);
    }
  }
  return { path: target, warnings };
}
