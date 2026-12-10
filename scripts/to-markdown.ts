#!/usr/bin/env npx tsx
/**
 * Generate detailed Deadlock hero guide markdown files from deadlock-data-raw JSON files.
 *
 * Reads: hero-data.json, ability-data.json, english.json
 * Writes: data/<hero>.md (one detailed guide per selectable hero)
 *
 * Usage: npx tsx scripts/to-markdown.ts [input-dir] [output-dir]
 */
import * as fs from 'fs';
import * as path from 'path';

interface LocationData {
  [key: string]: string;
}

interface Hero {
  Name?: string;
  Role?: string;
  Playstyle?: string;
  Lore?: string;
  IsSelectable?: boolean;
  IsDisabled?: boolean;
  BoundAbilities?: {
    [slot: string]: { Name: string; Key: string };
  };
  MaxHealth?: number;
  BaseHealthRegen?: number;
  MaxMoveSpeed?: number;
  SprintSpeed?: number;
  GroundDashDistanceInMeters?: number;
  AirDashDistanceInMeters?: number;
  LevelScaling?: {
    MaxHealth?: number;
    BulletDamage?: number;
    HeavyMeleeDamage?: number;
  };
  Weapon?: {
    Name?: string;
    BulletDamage?: number;
    BulletSpeed?: number;
    RoundsPerSecond?: number;
    ClipSize?: number;
    ReloadTime?: number;
    FalloffStartRange?: number;
    FalloffEndRange?: number;
  };
  Type?: string;
}

const loc: LocationData = JSON.parse(fs.readFileSync('deadlock-data-raw/english.json', 'utf-8'));

// Build inline attribute lookup
const inlineAttrs: { [key: string]: string } = {};
for (const [k, v] of Object.entries(loc)) {
  if (k.startsWith('InlineAttribute_')) {
    inlineAttrs[k.replace('InlineAttribute_', '')] = v as string;
  }
}

function cleanText(text: string): string {
  if (!text) return '';
  // Remove HTML tags
  let result = text.replace(/<[^>]+>/g, ' ');
  // Resolve inline attribute tokens {g:citadel_inline_attribute:'XXX'}
  result = result.replace(/\{g:citadel_inline_attribute:'([^']+)'\}/g, (match, key) => {
    return inlineAttrs[key] || '';
  });
  // Remove remaining template tokens
  result = result.replace(/\{[^}]+\}/g, '');
  // Collapse whitespace
  result = result.replace(/\s+/g, ' ').trim();
  return result;
}

function getLoc(key: string): string {
  return (loc[key] as string) || (loc[key.replace(/_(desc|summary)$/, '')] as string) || '';
}

function findAbilityDesc(abilityKey: string): string {
  const descKey = `${abilityKey}_desc`;
  if (loc[descKey]) {
    return cleanText(loc[descKey] as string);
  }
  if (loc[abilityKey]) {
    return cleanText(loc[abilityKey] as string);
  }
  return '';
}

function generateHeroGuide(heroKey: string, hero: Hero): string {
  const name = hero.Name || heroKey.replace('hero_', '');
  const role = getLoc(`${heroKey}_role`);
  const playstyle = getLoc(`${heroKey}_playstyle`);
  const lore = getLoc(`${heroKey}_lore`);

  const sections: string[] = [];

  sections.push(`# ${name} — Deadlock Hero Guide`);
  sections.push('');
  sections.push('## Overview');
  if (role) {
    sections.push(`**Role:** ${cleanText(role)}`);
  }
  sections.push('');
  if (playstyle) {
    sections.push(cleanText(playstyle));
  }
  sections.push('');

  if (lore) {
    sections.push('## Lore');
    const loreText = cleanText(lore);
    sections.push(loreText.substring(0, 500) + (loreText.length > 500 ? '...' : ''));
    sections.push('');
  }

  sections.push('## Abilities');
  sections.push('');

  if (hero.BoundAbilities) {
    const slotNames: Record<string, string> = { '1': 'Q', '2': 'E', '3': 'Shift', '4': 'Ult' };

    for (const slot of ['1', '2', '3', '4']) {
      const ab = hero.BoundAbilities[slot];
      if (!ab) continue;

      const abilityKey = ab.Key;
      const slotName = slotNames[slot] || slot;
      const abilityName = ab.Name || abilityKey.replace('ability_', '').replace(/_/g, ' ');

      sections.push(`### ${slot}.[${slotName}] ${abilityName}`);

      if (abilityKey) {
        const desc = findAbilityDesc(abilityKey);
        if (desc) {
          sections.push(desc);
        }
      }
      sections.push('');
    }
  }

  sections.push('## Stats');
  sections.push('');

  if (hero.MaxHealth) {
    sections.push(`- **Base HP:** ${hero.MaxHealth}`);
  }
  if (hero.BaseHealthRegen !== undefined) {
    sections.push(`- **Health Regen:** ${hero.BaseHealthRegen}/s`);
  }
  if (hero.MaxMoveSpeed) {
    sections.push(`- **Move Speed:** ${hero.MaxMoveSpeed} m/s`);
  }
  if (hero.SprintSpeed !== undefined) {
    sections.push(`- **Sprint Speed:** +${hero.SprintSpeed}`);
  }
  if (hero.GroundDashDistanceInMeters) {
    sections.push(`- **Ground Dash:** ${hero.GroundDashDistanceInMeters}m`);
  }
  if (hero.AirDashDistanceInMeters) {
    sections.push(`- **Air Dash:** ${hero.AirDashDistanceInMeters}m`);
  }

  if (hero.LevelScaling) {
    const scaling = hero.LevelScaling;
    if (scaling.MaxHealth) {
      sections.push(`- **HP per Power Level:** +${scaling.MaxHealth}`);
    }
    if (scaling.BulletDamage) {
      sections.push(`- **Bullet Damage per Power Level:** +${scaling.BulletDamage}`);
    }
    if (scaling.HeavyMeleeDamage) {
      sections.push(`- **Heavy Melee Damage per Power Level:** +${scaling.HeavyMeleeDamage}`);
    }
  }

  sections.push('');

  if (hero.Weapon) {
    sections.push('## Weapon');
    sections.push('');
    if (hero.Weapon.Name) {
      sections.push(`**${hero.Weapon.Name}**`);
    }
    if (hero.Weapon.BulletDamage) {
      sections.push(`- **Damage:** ${hero.Weapon.BulletDamage}`);
    }
    if (hero.Weapon.BulletSpeed) {
      sections.push(`- **Bullet Speed:** ${hero.Weapon.BulletSpeed} m/s`);
    }
    if (hero.Weapon.RoundsPerSecond) {
      sections.push(`- **Rounds Per Second:** ${hero.Weapon.RoundsPerSecond}`);
    }
    if (hero.Weapon.ClipSize) {
      sections.push(`- **Clip Size:** ${hero.Weapon.ClipSize}`);
    }
    if (hero.Weapon.ReloadTime) {
      sections.push(`- **Reload Time:** ${hero.Weapon.ReloadTime}s`);
    }
    if (hero.Weapon.FalloffStartRange !== undefined) {
      sections.push(`- **Damage Falloff:** ${hero.Weapon.FalloffStartRange}m - ${hero.Weapon.FalloffEndRange}m`);
    }
    sections.push('');
  }

  if (hero.Type) {
    sections.push(`**Hero Type:** ${hero.Type}`);
    sections.push('');
  }

  return sections.join('\n');
}

function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function main(): void {
  const src = process.argv[2] || 'deadlock-data-raw';
  const outDir = process.argv[3] || 'data';

  const heroData: { [key: string]: Hero } = JSON.parse(fs.readFileSync(path.join(src, 'hero-data.json'), 'utf-8'));

  if (!fs.existsSync(outDir)) {
    fs.mkdirSync(outDir, { recursive: true });
  }

  let count = 0;

  for (const [heroKey, hero] of Object.entries(heroData)) {
    if (!hero.IsSelectable || hero.IsDisabled) continue;

    const name = hero.Name || heroKey.replace('hero_', '');

    if (['targetdummy', 'silver_(transformed)', 'generic_person'].includes(name.toLowerCase())) continue;

    const guide = generateHeroGuide(heroKey, hero);
    const slug = slugify(name);
    const outputPath = path.join(outDir, `${slug}.md`);

    fs.writeFileSync(outputPath, guide, 'utf-8');
    console.log(`Generated: ${slug}.md`);
    count++;
  }

  console.log(`\nGenerated ${count} hero guides in ${outDir}/`);
}

main();