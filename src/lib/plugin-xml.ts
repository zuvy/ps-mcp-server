import { XMLParser } from 'fast-xml-parser';
import { create } from 'xmlbuilder2';
import fs from 'fs';

// ---- Types ----------------------------------------------------------------

export interface AccessField {
  table: string;
  field: string;
  access: string; // 'ViewOnly' | 'FullAccess'
}

export interface PluginLink {
  title: string;
  displayText: string;
  path: string;
  uiContextIds: string[];
}

export interface PluginXmlData {
  name: string;
  version: string;
  description: string;
  /** true if <oauth/> or <oauth accessLevelV1Api="..."/> is present */
  oauth: boolean;
  /** READ | FULL | NONE — only present when oauth is true */
  accessLevelV1Api?: string;
  autoinstall?: {
    required: boolean;
    autoenable?: { required: boolean };
    autoredeploy?: boolean;
  };
  /** Fields inside <access_request><field ...> */
  accessRequest: AccessField[];
  /** CDN names inside <access_request><cdn_request><cdn name="..."> */
  cdnRequest: string[];
  publisher: {
    name: string;
    contact: {
      email: string;
      phone?: string;
    };
  };
  /** Top-level <links> */
  links?: PluginLink[];
  /** <registration url="..."/> */
  registration?: { url: string };
  /** <openid host="..." port="..."> */
  openid?: {
    host: string;
    port: string;
    links?: PluginLink[];
  };
}

// ---- Parser config ---------------------------------------------------------

const PARSER = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  allowBooleanAttributes: true,
  isArray: (name) =>
    ['field', 'link', 'ui_context', 'cdn', 'event_subscription'].includes(name),
});

// ---- Parse -----------------------------------------------------------------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Obj = Record<string, any>;

function asStr(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

function parseLinks(linksBlock: unknown): PluginLink[] {
  if (!linksBlock || typeof linksBlock !== 'object') return [];
  const lb = linksBlock as Obj;
  const raw: unknown[] = Array.isArray(lb['link']) ? lb['link'] : lb['link'] ? [lb['link']] : [];
  return raw.map((l) => {
    const link = l as Obj;
    const uiContextIds: string[] = [];
    const uiCtxs = link['ui_contexts'];
    if (uiCtxs && typeof uiCtxs === 'object') {
      const ctxBlock = uiCtxs as Obj;
      const ctxArr: unknown[] = Array.isArray(ctxBlock['ui_context'])
        ? ctxBlock['ui_context']
        : ctxBlock['ui_context']
        ? [ctxBlock['ui_context']]
        : [];
      for (const c of ctxArr) {
        const id = asStr((c as Obj)['@_id']);
        if (id) uiContextIds.push(id);
      }
    }
    return {
      title: asStr(link['@_title']) ?? '',
      displayText: asStr(link['@_display-text']) ?? '',
      path: asStr(link['@_path']) ?? '',
      uiContextIds,
    };
  });
}

export function parsePluginXml(xmlString: string): PluginXmlData {
  const parsed = PARSER.parse(xmlString) as Obj;
  const p: Obj = parsed['plugin'] ?? {};

  // OAuth
  const hasOauth = 'oauth' in p;
  let accessLevelV1Api: string | undefined;
  if (hasOauth) {
    const oa = p['oauth'];
    if (oa && typeof oa === 'object') {
      const level = asStr(oa['@_accessLevelV1Api']);
      if (level) accessLevelV1Api = level;
    }
  }

  // Autoinstall
  let autoinstall: PluginXmlData['autoinstall'];
  if ('autoinstall' in p) {
    const ai = (p['autoinstall'] ?? {}) as Obj;
    autoinstall = {
      required: ai['@_required'] === 'true' || ai['@_required'] === true,
      autoredeploy: 'autoredeploy' in ai,
    };
    if ('autoenable' in ai) {
      const ae = (ai['autoenable'] ?? {}) as Obj;
      autoinstall.autoenable = {
        required: ae['@_required'] === 'true' || ae['@_required'] === true,
      };
    }
  }

  // access_request
  const accessRequest: AccessField[] = [];
  const cdnRequest: string[] = [];
  if ('access_request' in p) {
    const arRaw = p['access_request'];
    // Empty <access_request></access_request> parses as '' or null — treat as no fields
    const ar: Obj = arRaw && typeof arRaw === 'object' ? (arRaw as Obj) : {};
    const fields: unknown[] = Array.isArray(ar['field']) ? ar['field'] : ar['field'] ? [ar['field']] : [];
    for (const f of fields) {
      const fobj = f as Obj;
      accessRequest.push({
        table: asStr(fobj['@_table']) ?? '',
        field: asStr(fobj['@_field']) ?? '',
        access: asStr(fobj['@_access']) ?? 'ViewOnly',
      });
    }
    if (ar['cdn_request'] && typeof ar['cdn_request'] === 'object') {
      const cr = ar['cdn_request'] as Obj;
      const cdns: unknown[] = Array.isArray(cr['cdn']) ? cr['cdn'] : cr['cdn'] ? [cr['cdn']] : [];
      for (const c of cdns) {
        const name = asStr((c as Obj)['@_name']);
        if (name) cdnRequest.push(name);
      }
    }
  }

  // Publisher
  const pub = (p['publisher'] ?? {}) as Obj;
  const contact = (pub['contact'] ?? {}) as Obj;
  const publisher: PluginXmlData['publisher'] = {
    name: asStr(pub['@_name']) ?? '',
    contact: {
      email: asStr(contact['@_email']) ?? '',
      phone: asStr(contact['@_phone']),
    },
  };

  // Links (top-level)
  const links = parseLinks(p['links']);

  // Registration
  let registration: PluginXmlData['registration'];
  if ('registration' in p) {
    const reg = (p['registration'] ?? {}) as Obj;
    registration = { url: asStr(reg['@_url']) ?? '' };
  }

  // OpenID
  let openid: PluginXmlData['openid'];
  if ('openid' in p) {
    const oid = (p['openid'] ?? {}) as Obj;
    openid = {
      host: asStr(oid['@_host']) ?? '',
      port: asStr(oid['@_port']) ?? '',
      links: parseLinks(oid['links']),
    };
  }

  return {
    name: asStr(p['@_name']) ?? '',
    version: asStr(p['@_version']) ?? '',
    description: asStr(p['@_description']) ?? '',
    oauth: hasOauth,
    accessLevelV1Api,
    autoinstall,
    accessRequest,
    cdnRequest,
    publisher,
    links: links.length > 0 ? links : undefined,
    registration,
    openid,
  };
}

export function readPluginXml(filePath: string): PluginXmlData {
  const xml = fs.readFileSync(filePath, 'utf-8');
  return parsePluginXml(xml);
}

// ---- Build -----------------------------------------------------------------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function buildLinksElement(parent: any, links: PluginLink[]): void {
  const linksEl = parent.ele('links');
  for (const link of links) {
    const linkEl = linksEl.ele('link', {
      title: link.title,
      'display-text': link.displayText,
      path: link.path,
    });
    if (link.uiContextIds.length > 0) {
      const ctxs = linkEl.ele('ui_contexts');
      for (const id of link.uiContextIds) {
        ctxs.ele('ui_context', { id });
      }
    }
  }
}

export function buildPluginXml(data: PluginXmlData): string {
  const doc = create({ version: '1.0', encoding: 'UTF-8' });
  const plugin = doc.ele('plugin', {
    xmlns: 'http://plugin.powerschool.pearson.com',
    'xmlns:xsi': 'http://www.w3.org/2001/XMLSchema-instance',
    'xsi:schemaLocation': 'http://plugin.powerschool.pearson.com plugin.xsd',
    name: data.name,
    version: data.version,
    description: data.description,
  });

  // oauth
  if (data.oauth) {
    const oauthAttrs: Record<string, string> = {};
    if (data.accessLevelV1Api && data.accessLevelV1Api !== 'NONE') {
      oauthAttrs['accessLevelV1Api'] = data.accessLevelV1Api;
    }
    plugin.ele('oauth', oauthAttrs);
  }

  // autoinstall
  if (data.autoinstall) {
    const ai = plugin.ele('autoinstall');
    if (data.autoinstall.required) ai.att('required', 'true');
    if (data.autoinstall.autoenable) {
      const ae = ai.ele('autoenable');
      if (data.autoinstall.autoenable.required) ae.att('required', 'true');
    }
    if (data.autoinstall.autoredeploy) ai.ele('autoredeploy');
  }

  // access_request
  const hasAccessRequest =
    data.accessRequest.length > 0 || data.cdnRequest.length > 0 || data.oauth;
  if (hasAccessRequest) {
    const ar = plugin.ele('access_request');
    if (data.cdnRequest.length > 0) {
      const cr = ar.ele('cdn_request');
      for (const cdn of data.cdnRequest) {
        cr.ele('cdn', { name: cdn });
      }
    }
    for (const f of data.accessRequest) {
      ar.ele('field', { table: f.table, field: f.field, access: f.access });
    }
  }

  // publisher
  const pub = plugin.ele('publisher', { name: data.publisher.name });
  const contactAttrs: Record<string, string> = {
    email: data.publisher.contact.email,
  };
  if (data.publisher.contact.phone) {
    contactAttrs['phone'] = data.publisher.contact.phone;
  }
  pub.ele('contact', contactAttrs);

  // registration
  if (data.registration !== undefined) {
    plugin.ele('registration', { url: data.registration.url });
  }

  // openid
  if (data.openid) {
    const oid = plugin.ele('openid', {
      host: data.openid.host,
      port: data.openid.port,
    });
    if (data.openid.links && data.openid.links.length > 0) {
      buildLinksElement(oid, data.openid.links);
    }
  }

  // top-level links
  if (data.links && data.links.length > 0) {
    buildLinksElement(plugin, data.links);
  }

  return doc.end({ prettyPrint: true });
}

export function writePluginXml(filePath: string, data: PluginXmlData): void {
  fs.writeFileSync(filePath, buildPluginXml(data), 'utf-8');
}

// ---- In-place edits -------------------------------------------------------
// These change only the targeted text and leave every other byte of the file
// (formatting, comments, attribute order, line endings) untouched.

/** Matches a start tag; quoted attribute values may contain '>'. */
export function startTagRe(name: string, flags = ''): RegExp {
  return new RegExp(`<${name}(?=[\\s>/])(?:[^>"']|"[^"]*"|'[^']*')*>`, flags);
}

function escapeAttr(value: string, quote: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(new RegExp(quote, 'g'), quote === '"' ? '&quot;' : '&apos;');
}

/** Read an attribute value from a start tag's text. */
export function tagAttr(tag: string, attr: string): string | undefined {
  const m = tag.match(new RegExp(`\\s${attr}\\s*=\\s*(["'])([^"']*)\\1`));
  return m?.[2];
}

/** Replace an existing attribute's value in a start tag's text. Returns null if the attribute is missing. */
export function replaceTagAttr(tag: string, attr: string, value: string): string | null {
  const re = new RegExp(`(\\s${attr}\\s*=\\s*)(["'])[^"']*\\2`);
  if (!re.test(tag)) return null;
  return tag.replace(re, (_m, pre: string, q: string) => `${pre}${q}${escapeAttr(value, q)}${q}`);
}

/** Change only one attribute of the <plugin> element. */
export function setPluginAttribute(filePath: string, attr: string, value: string): void {
  const xml = fs.readFileSync(filePath, 'utf-8');
  const tag = xml.match(startTagRe('plugin'));
  if (!tag || tag.index === undefined) throw new Error(`No <plugin> element found in ${filePath}`);
  const newTag = replaceTagAttr(tag[0], attr, value);
  if (newTag === null) throw new Error(`<plugin> has no ${attr} attribute in ${filePath}`);
  fs.writeFileSync(filePath, xml.slice(0, tag.index) + newTag + xml.slice(tag.index + tag[0].length), 'utf-8');
}

/** Change only the version attribute of the <plugin> element. */
export function setPluginVersion(filePath: string, version: string): void {
  setPluginAttribute(filePath, 'version', version);
}

const fieldKey = (table: string, field: string) => `${table.toUpperCase()}.${field.toUpperCase()}`;

function lineStart(xml: string, pos: number): number {
  return xml.lastIndexOf('\n', pos - 1) + 1;
}

function indentAt(xml: string, pos: number): string {
  return xml.slice(lineStart(xml, pos), pos).match(/^[ \t]*/)![0];
}

/**
 * Remove and add <field> entries in <access_request>, touching nothing else.
 * Fields not removed keep their exact text (including their access level).
 * New fields go in sorted (TABLE, FIELD) position among the existing ones,
 * using the file's indentation and line endings. Creates <access_request>
 * before <publisher> if the file has none.
 */
export function editAccessFields(
  filePath: string,
  change: { remove?: Array<{ table: string; field: string }>; add?: AccessField[] },
): void {
  const xml = fs.readFileSync(filePath, 'utf-8');
  const eol = xml.includes('\r\n') ? '\r\n' : '\n';
  const removeKeys = new Set((change.remove ?? []).map((f) => fieldKey(f.table, f.field)));
  const add = [...(change.add ?? [])].sort((a, b) => fieldKey(a.table, a.field).localeCompare(fieldKey(b.table, b.field)));
  if (removeKeys.size === 0 && add.length === 0) return;
  const fieldText = (f: AccessField) =>
    `<field table="${escapeAttr(f.table, '"')}" field="${escapeAttr(f.field, '"')}" access="${escapeAttr(f.access, '"')}"/>`;

  // Find or create the <access_request> element (open tag through close tag)
  const open = xml.match(startTagRe('access_request'));
  if (!open || open.index === undefined) {
    if (add.length === 0) return;
    const pub = xml.match(startTagRe('publisher')) ?? xml.match(/<\/plugin>/);
    if (!pub || pub.index === undefined) throw new Error(`No <publisher> or </plugin> found in ${filePath}`);
    const indent = indentAt(xml, pub.index);
    const unit = indent || '  ';
    const block =
      `<access_request>${eol}` +
      add.map((f) => `${indent}${unit}${fieldText(f)}${eol}`).join('') +
      `${indent}</access_request>${eol}${indent}`;
    fs.writeFileSync(filePath, xml.slice(0, pub.index) + block + xml.slice(pub.index), 'utf-8');
    return;
  }
  const parentIndent = indentAt(xml, open.index);
  const childIndentDefault = parentIndent + (parentIndent || '  ');
  if (open[0].endsWith('/>')) {
    if (add.length === 0) return;
    const opened = open[0].replace(/\s*\/>$/, '>');
    const block =
      `${opened}${eol}` +
      add.map((f) => `${childIndentDefault}${fieldText(f)}${eol}`).join('') +
      `${parentIndent}</access_request>`;
    fs.writeFileSync(filePath, xml.slice(0, open.index) + block + xml.slice(open.index + open[0].length), 'utf-8');
    return;
  }
  const innerStart = open.index + open[0].length;
  const closeIdx = xml.indexOf('</access_request>', innerStart);
  if (closeIdx < 0) throw new Error(`<access_request> is not closed in ${filePath}`);
  let inner = xml.slice(innerStart, closeIdx);

  const fieldRe = /<field(?=[\s>/])(?:[^>"']|"[^"]*"|'[^']*')*?(?:\/>|>\s*<\/field>)/g;
  const fields = () =>
    [...inner.matchAll(fieldRe)].map((m) => ({
      start: m.index!,
      end: m.index! + m[0].length,
      key: fieldKey(tagAttr(m[0], 'table') ?? '', tagAttr(m[0], 'field') ?? ''),
    }));

  // Remove: drop the whole line when the field is alone on it
  for (const f of fields().reverse()) {
    if (!removeKeys.has(f.key)) continue;
    const ls = lineStart(inner, f.start);
    const nl = inner.indexOf('\n', f.end);
    const le = nl < 0 ? inner.length : nl + 1;
    const aloneOnLine = /^[ \t]*$/.test(inner.slice(ls, f.start)) && /^[ \t\r]*$/.test(inner.slice(f.end, nl < 0 ? inner.length : nl));
    inner = aloneOnLine && nl >= 0 ? inner.slice(0, ls) + inner.slice(le) : inner.slice(0, f.start) + inner.slice(f.end);
  }

  // Add: before the first existing field that sorts after it, else after the last field
  const existing = fields();
  const childIndent = existing.length ? indentAt(inner, existing[0].start) : childIndentDefault;
  for (const f of add) {
    const key = fieldKey(f.table, f.field);
    const current = fields();
    if (current.some((c) => c.key === key)) continue;
    const next = current.find((c) => c.key.localeCompare(key) > 0);
    if (next) {
      const ls = lineStart(inner, next.start);
      inner = inner.slice(0, ls) + `${childIndent}${fieldText(f)}${eol}` + inner.slice(ls);
    } else if (current.length) {
      const last = current[current.length - 1]!;
      inner = inner.slice(0, last.end) + `${eol}${childIndent}${fieldText(f)}` + inner.slice(last.end);
    } else if (inner.includes('\n')) {
      // Empty or cdn_request-only block: add just before the closing tag's line
      const ls = lineStart(inner, inner.length);
      inner = inner.slice(0, ls) + `${childIndent}${fieldText(f)}${eol}` + inner.slice(ls);
    } else {
      inner = `${eol}${childIndent}${fieldText(f)}${eol}${parentIndent}`;
    }
  }

  fs.writeFileSync(filePath, xml.slice(0, innerStart) + inner + xml.slice(closeIdx), 'utf-8');
}
