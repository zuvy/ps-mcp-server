import fs from 'fs';
import path from 'path';

export interface FixtureOptions {
  name?: string;
  version?: string;
  namespace?: string;
  /** file name → contents, written under queries_root/ */
  queries?: Record<string, string>;
}

export function queryFile(...names: string[]): string {
  const qs = names
    .map((n) => `  <query name="${n}" coreTable="students" flattened="true">\n    <sql><![CDATA[select 1 from dual]]></sql>\n  </query>`)
    .join('\n');
  return `<queries>\n${qs}\n</queries>\n`;
}

/** Writes a minimal plugin (plugin.xml, queries_root, web_root) into `root`. */
export function writePlugin(root: string, opts: FixtureOptions = {}): void {
  const {
    name = 'test_plugin',
    version = '1.0.0',
    namespace = 'http://plugin.powerschool.pearson.com',
    queries = { 'com.test.named_queries.xml': queryFile('com.test.a') },
  } = opts;
  fs.mkdirSync(path.join(root, 'queries_root'), { recursive: true });
  fs.mkdirSync(path.join(root, 'web_root', 'admin'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'plugin.xml'),
    `<?xml version="1.0" encoding="UTF-8"?>
<plugin xmlns="${namespace}" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
  xsi:schemaLocation="${namespace} plugin.xsd" name="${name}" version="${version}" description="test">
  <publisher name="Tester">
    <contact email="t@example.com"/>
  </publisher>
</plugin>
`,
  );
  for (const [f, xml] of Object.entries(queries)) {
    fs.writeFileSync(path.join(root, 'queries_root', f), xml);
  }
  fs.writeFileSync(path.join(root, 'web_root', 'admin', 'page.html'), '<p>hi</p>\n');
}
