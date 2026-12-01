import { describe, it, expect } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { setPluginVersion, setPluginAttribute, editAccessFields, readPluginXml } from '../lib/plugin-xml.js';
import { renameQueryNamespace, readQueryXml } from '../lib/query-xml.js';

function write(xml: string): string {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pxml-')), 'plugin.xml');
  fs.writeFileSync(f, xml);
  return f;
}

const ORIGINAL = `<?xml version="1.0" encoding="UTF-8"?>
<!-- keep this comment -->
<plugin xmlns="http://plugin.powerschool.pearson.com"
        name="my_plugin"   description="a > b, odd spacing"
        version="0.2.1"
        xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
\t<publisher name="Me"><contact email="me@example.com"/></publisher>
\t<access_request version="9.9.9"/>
</plugin>
`;

describe('setPluginVersion', () => {
  it('changes only the <plugin> version attribute', () => {
    const f = write(ORIGINAL);
    setPluginVersion(f, '1.0.1');
    expect(fs.readFileSync(f, 'utf-8')).toBe(ORIGINAL.replace('version="0.2.1"', 'version="1.0.1"'));
    expect(readPluginXml(f).version).toBe('1.0.1');
  });

  it('keeps single quotes and CRLF line endings', () => {
    const xml = "<?xml version='1.0'?>\r\n<plugin name='x' version='1.0.0'>\r\n</plugin>\r\n";
    const f = write(xml);
    setPluginVersion(f, '1.0.1');
    expect(fs.readFileSync(f, 'utf-8')).toBe(xml.replace("version='1.0.0'", "version='1.0.1'"));
  });

  it('throws when the plugin element has no version', () => {
    expect(() => setPluginVersion(write('<plugin name="x"></plugin>'), '1.0.0')).toThrow(/no version attribute/);
  });
});

describe('setPluginAttribute', () => {
  it('changes only the <plugin> name attribute', () => {
    const f = write(ORIGINAL);
    setPluginAttribute(f, 'name', 'new_name');
    expect(fs.readFileSync(f, 'utf-8')).toBe(ORIGINAL.replace('name="my_plugin"', 'name="new_name"'));
  });

  it('leaves <publisher name> alone', () => {
    const f = write(ORIGINAL);
    setPluginAttribute(f, 'name', 'x');
    expect(fs.readFileSync(f, 'utf-8')).toContain('<publisher name="Me">');
  });
});

const WITH_ACCESS = `<?xml version="1.0" encoding="UTF-8"?>
<plugin xmlns="http://plugin.powerschool.pearson.com" name="p" version="1.0.0">
    <!-- fields we need -->
    <access_request>
        <cdn_request><cdn name="cdn1"/></cdn_request>
        <field table="STUDENTS" field="DCID" access="FullAccess" />
        <field table="STUDENTS" field="LASTFIRST" access="ViewOnly"/>
        <field table="TERMS" field="ID" access="ViewOnly"/>
    </access_request>
    <publisher name="Me"><contact email="me@example.com"/></publisher>
</plugin>
`;

describe('editAccessFields', () => {
  it('adds a field in sorted position with the existing indentation, touching nothing else', () => {
    const f = write(WITH_ACCESS);
    editAccessFields(f, { add: [{ table: 'STUDENTS', field: 'ID', access: 'ViewOnly' }] });
    expect(fs.readFileSync(f, 'utf-8')).toBe(WITH_ACCESS.replace(
      '        <field table="STUDENTS" field="LASTFIRST"',
      '        <field table="STUDENTS" field="ID" access="ViewOnly"/>\n        <field table="STUDENTS" field="LASTFIRST"',
    ));
  });

  it('adds after the last field when it sorts last', () => {
    const f = write(WITH_ACCESS);
    editAccessFields(f, { add: [{ table: 'USERS', field: 'DCID', access: 'ViewOnly' }] });
    expect(fs.readFileSync(f, 'utf-8')).toBe(WITH_ACCESS.replace(
      '<field table="TERMS" field="ID" access="ViewOnly"/>',
      '<field table="TERMS" field="ID" access="ViewOnly"/>\n        <field table="USERS" field="DCID" access="ViewOnly"/>',
    ));
  });

  it('removes only the removed lines and keeps the others byte-for-byte', () => {
    const f = write(WITH_ACCESS);
    editAccessFields(f, { remove: [{ table: 'students', field: 'lastfirst' }] });
    expect(fs.readFileSync(f, 'utf-8')).toBe(
      WITH_ACCESS.replace('        <field table="STUDENTS" field="LASTFIRST" access="ViewOnly"/>\n', ''),
    );
  });

  it('creates <access_request> before <publisher> when missing', () => {
    const noAccess = ORIGINAL.replace('\t<access_request version="9.9.9"/>\n', '');
    const f = write(noAccess);
    editAccessFields(f, { add: [{ table: 'STUDENTS', field: 'ID', access: 'ViewOnly' }] });
    expect(fs.readFileSync(f, 'utf-8')).toBe(noAccess.replace(
      '\t<publisher',
      '\t<access_request>\n\t\t<field table="STUDENTS" field="ID" access="ViewOnly"/>\n\t</access_request>\n\t<publisher',
    ));
    expect(readPluginXml(f).accessRequest).toEqual([{ table: 'STUDENTS', field: 'ID', access: 'ViewOnly' }]);
  });

  it('fills an empty or self-closing <access_request>', () => {
    for (const empty of ['  <access_request/>', '  <access_request></access_request>']) {
      const f = write(`<plugin name="p" version="1">\n${empty}\n</plugin>\n`);
      editAccessFields(f, { add: [{ table: 'A', field: 'B', access: 'ViewOnly' }] });
      expect(fs.readFileSync(f, 'utf-8')).toBe(
        '<plugin name="p" version="1">\n  <access_request>\n    <field table="A" field="B" access="ViewOnly"/>\n  </access_request>\n</plugin>\n',
      );
    }
  });

  it('keeps CRLF line endings', () => {
    const xml = WITH_ACCESS.replace(/\n/g, '\r\n');
    const f = write(xml);
    editAccessFields(f, { add: [{ table: 'SCHOOLS', field: 'NAME', access: 'ViewOnly' }], remove: [{ table: 'TERMS', field: 'ID' }] });
    const out = fs.readFileSync(f, 'utf-8');
    expect(out.replace(/\r\n/g, '')).not.toContain('\n');
    expect(readPluginXml(f).accessRequest.map((a) => `${a.table}.${a.field}`)).toEqual(['SCHOOLS.NAME', 'STUDENTS.DCID', 'STUDENTS.LASTFIRST']);
  });
});

describe('renameQueryNamespace', () => {
  const QUERIES = `<queries>
  <!-- org.old.keep is mentioned here and stays -->
  <query name="org.old.a" coreTable="students" flattened="true">
    <sql><![CDATA[select 'org.old.a' from dual]]></sql>
  </query>
  <query  coreTable="x"   name="other.b">
    <sql>select 1 from dual</sql>
  </query>
</queries>
`;

  it('renames only matching <query name> attributes', () => {
    const f = write(QUERIES);
    expect(renameQueryNamespace(f, 'org.old', 'com.new')).toEqual([{ old: 'org.old.a', new: 'com.new.a' }]);
    expect(fs.readFileSync(f, 'utf-8')).toBe(QUERIES.replace('<query name="org.old.a"', '<query name="com.new.a"'));
    expect(readQueryXml(f).queries.map((q) => q.name)).toEqual(['com.new.a', 'other.b']);
  });

  it('does not write the file when nothing matches', () => {
    const f = write(QUERIES);
    const before = fs.statSync(f).mtimeMs;
    expect(renameQueryNamespace(f, 'nope', 'x')).toEqual([]);
    expect(fs.statSync(f).mtimeMs).toBe(before);
  });
});
