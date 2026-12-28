import { readFileSync } from 'node:fs';

// Validate only names and binding hints, never the user's argument values.
const SWITCH_TYPE = 'System.Management.Automation.SwitchParameter';
const MAX_SUGGESTIONS = 3;
const MAX_SUGGEST_DISTANCE = 2;

let cachedProfile;

function editDistance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(row[j - 1] + 1, prev[j] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (row[j] < rowMin) rowMin = row[j];
    }
    if (rowMin > max) return max + 1;
    prev = row;
  }
  return prev[b.length];
}

function suggest(name, candidates) {
  const scored = [];
  for (const [lc, display] of candidates) {
    const distance = editDistance(name, lc, MAX_SUGGEST_DISTANCE);
    if (distance <= MAX_SUGGEST_DISTANCE) scored.push([distance, display]);
  }
  if (!scored.length) return '';
  scored.sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  const best = scored.slice(0, MAX_SUGGESTIONS).map(([, display]) => `'${display}'`);
  return ` (did you mean ${best.join(', ')}?)`;
}

// Keep only one Windows profile snapshot per Pi process.
function loadProfile(profilePath) {
  if (cachedProfile?.profilePath === profilePath) return cachedProfile;
  let runtime;
  try {
    runtime = JSON.parse(readFileSync(profilePath, 'utf8').replace(/^\uFEFF/, '')).Runtime;
  } catch {
    throw new Error('compatibility profile is unavailable or unreadable');
  }
  if (!runtime || typeof runtime !== 'object') throw new Error('compatibility profile has no runtime metadata');
  const commands = new Map();
  const aliases = new Map();
  for (const versions of Object.values(runtime.Modules ?? {})) {
    for (const module of Object.values(versions ?? {})) {
      for (const section of ['Cmdlets', 'Functions']) {
        for (const [name, info] of Object.entries(module?.[section] ?? {})) {
          const lc = name.toLowerCase();
          if (!commands.has(lc)) commands.set(lc, { name, info }); // first definition wins
        }
      }
      for (const [alias, target] of Object.entries(module?.Aliases ?? {})) aliases.set(alias.toLowerCase(), target);
    }
  }
  if (commands.size === 0) throw new Error('compatibility profile has no command metadata');
  const common = new Map(Object.entries(runtime.Common?.Parameters ?? {}).map(([name, info]) => [name.toLowerCase(), { name, isSwitch: info?.Type === SWITCH_TYPE }]));
  const commonAliases = new Map(Object.entries(runtime.Common?.ParameterAliases ?? {}).map(([alias, target]) => [alias.toLowerCase(), target]));
  cachedProfile = { profilePath, commands, aliases, common, commonAliases, candidates: [...commands].map(([lc, entry]) => [lc, entry.name]) };
  return cachedProfile;
}

export function checkMetadata(profilePath, commands) {
  const profile = loadProfile(profilePath);
  for (const command of commands) {
    const name = command.name;
    const lc = name.toLowerCase();
    // Aliases are rejected so safety matching cannot be bypassed by name.
    const aliasTarget = profile.aliases.get(lc);
    if (aliasTarget) throw new Error(`command '${name}' is an alias for '${aliasTarget}'; use the canonical command name`);
    const entry = profile.commands.get(lc);
    if (!entry) {
      // whoami[.exe] is the only native tool accepted here; its arguments
      // are restricted separately by policy.
      if (lc !== 'whoami' && lc !== 'whoami.exe') {
        throw new Error(`command '${name}' is not known in this profile${suggest(lc, profile.candidates)}`);
      }
      continue;
    }
    const info = entry.info;
    let sets = info.ParameterSets ?? [];
    let positional = command.values;
    const paramMap = new Map();
    for (const [pname, pinfo] of Object.entries(info.Parameters ?? {})) {
      paramMap.set(pname.toLowerCase(), { name: pname, isSwitch: pinfo?.Type === SWITCH_TYPE, sets: pinfo?.ParameterSets });
    }
    const aliasMap = new Map(Object.entries(info.ParameterAliases ?? {}).map(([alias, target]) => [alias.toLowerCase(), target]));
    const used = new Set();
    for (const parameter of command.parameters ?? []) {
      const lcParam = parameter.name.toLowerCase();
      const canonical = aliasMap.get(lcParam) ?? profile.commonAliases.get(lcParam) ?? parameter.name;
      const clc = canonical.toLowerCase();
      const found = paramMap.get(clc) ?? profile.common.get(clc);
      if (!found) {
        const candidates = [...paramMap, ...profile.common].map(([k, p]) => [k, p.name]);
        throw new Error(`parameter '${parameter.name}' of command '${entry.name}' is not known${suggest(lcParam, candidates)}`);
      }
      if (used.has(clc)) throw new Error(`parameter '${found.name}' of command '${entry.name}' is duplicated (also given as '${parameter.name}')`);
      used.add(clc);
      if (!found.isSwitch && !parameter.hasArgument) {
        throw new Error(`parameter '${found.name}' of command '${entry.name}' requires a value (it is not a switch)`);
      }
      if (!found.isSwitch && !parameter.inline) positional--;
      if (sets.length && found.sets) {
        sets = sets.filter(set => Object.hasOwn(found.sets, set));
        if (!sets.length) throw new Error(`parameters of command '${entry.name}' belong to incompatible parameter sets`);
      }
    }
    // Don't assume the absence of mandatory named parameters when the pipeline or positions can bind them.
    if (!command.piped && positional === 0) {
      const missing = sets.map(set => [...paramMap].find(([key, p]) =>
        !used.has(key) && p.sets?.[set]?.Flags?.includes('Mandatory'))?.[1].name);
      if (missing.length && missing.every(Boolean)) {
        throw new Error(`${entry.name} requires a value for ${[...new Set(missing)].map(n => '-' + n).join(' or ')}`);
      }
      if (/^(Set|Add)-Content$/i.test(name) && !used.has('value')) throw new Error(`${entry.name} requires -Value or pipeline input`);
      if (/^(Start|Stop|Restart|Set)-Service$/i.test(name) && !['name', 'displayname', 'inputobject'].some(p => used.has(p))) {
        throw new Error(`${entry.name} requires a service target or pipeline input`);
      }
    }
  }
}