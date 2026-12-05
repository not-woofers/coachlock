#!/usr/bin/env python3
"""
Generates hero guides from deadlock-data JSON into markdown for RAG ingestion.
Reads hero-data.json, ability-data.json, item-data.json, and english.json localization.
Outputs structured markdown files to /data directory.
"""
import json
import os
import sys
from pathlib import Path

DEADLOCK_DATA_DIR = Path(__file__).parent.parent / "deadlock-data" / "data"
OUTPUT_DIR = Path(__file__).parent.parent / "data"


def load_json(path: Path):
    with open(path, 'r', encoding='utf-8') as f:
        return json.load(f)


def main():
    print("Loading deadlock-data JSON files...")

    hero_data = load_json(DEADLOCK_DATA_DIR / "json" / "hero-data.json")
    ability_data = load_json(DEADLOCK_DATA_DIR / "json" / "ability-data.json")
    item_data = load_json(DEADLOCK_DATA_DIR / "json" / "item-data.json")
    localization = load_json(DEADLOCK_DATA_DIR / "localizations" / "english.json")

    # Build ability lookup by key
    ability_by_key = {}
    for key, ability in ability_data.items():
        if 'Key' in ability:
            ability_by_key[ability['Key']] = ability
        else:
            ability_by_key[key] = ability

    # Build item lookup
    item_by_key = {}
    for key, item in item_data.items():
        if 'Slot' in item and item['Slot']:
            item_by_key[key] = item

    # Filter selectable heroes
    heroes = {
        k: v for k, v in hero_data.items()
        if not v.get('IsDisabled') and v.get('IsSelectable') and not v.get('InDevelopment', False)
    }

    print(f"Found {len(heroes)} selectable heroes")

    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

    for hero_key, hero in heroes.items():
        hero_name = hero.get('Name', hero_key)
        print(f"Generating guide for {hero_name} ({hero_key})...")

        # Get abilities
        abilities = hero.get('BoundAbilities', {})
        ability_details = []
        for slot_num, ability_info in abilities.items():
            ability_key = ability_info.get('Key', '')
            ability_name = ability_info.get('Name', '')
            ability_detail = ability_by_key.get(ability_key, {})
            ability_details.append({
                'slot': slot_num,
                'name': ability_name,
                'key': ability_key,
                'detail': ability_detail
            })

        # Build markdown
        md = []
        md.append(f"# {hero_name} — Deadlock Hero Guide\n")
        md.append(f"## Overview")
        md.append(f"{hero_name} is a {hero.get('Type', 'hero')} with a focus on {hero.get('Role', 'combat')}. "
                  f"Base health: {hero.get('MaxHealth', '?')}, Move speed: {hero.get('MaxMoveSpeed', '?')} m/s.\n")

        md.append("## Abilities\n")
        for ability in ability_details:
            detail = ability['detail']
            md.append(f"### {ability['slot']}. {ability['name']} ({ability['key']})")

            # Cooldown
            cooldown = detail.get('AbilityCooldown')
            if cooldown:
                if isinstance(cooldown, dict):
                    cd_val = cooldown.get('Value', '?')
                    cd_scale = cooldown.get('Scale', {}).get('Value', 1) if isinstance(cooldown.get('Scale'), dict) else 1
                    md.append(f"- **Cooldown:** {cd_val}s")
                elif isinstance(cooldown, list):
                    # Handle array of cooldowns per level
                    md.append(f"- **Cooldown:** {', '.join(str(c) for c in cooldown)}s")
                else:
                    md.append(f"- **Cooldown:** {cooldown}s")

            # Channel time
            channel = detail.get('AbilityChannelTime')
            if channel:
                md.append(f"- **Channel Time:** {channel}s")

            # Damage/DPS
            dps = detail.get('DPS')
            if dps:
                if isinstance(dps, dict):
                    dps_val = dps.get('Value', '?')
                    dps_scale = dps.get('Scale', {}).get('Value', '') if isinstance(dps.get('Scale'), dict) else ''
                    dps_type = dps.get('Scale', {}).get('Type', '') if isinstance(dps.get('Scale'), dict) else ''
                    md.append(f"- **DPS:** {dps_val} ({dps_scale} {dps_type})")
                elif isinstance(dps, list):
                    md.append(f"- **DPS:** {', '.join(str(d) for d in dps)}")
                else:
                    md.append(f"- **DPS:** {dps}")

            # Range
            cast_range = detail.get('AbilityCastRange')
            if cast_range:
                if isinstance(cast_range, dict):
                    r_val = cast_range.get('Value', '?')
                    md.append(f"- **Cast Range:** {r_val}m")
                else:
                    md.append(f"- **Cast Range:** {cast_range}m")

            # Duration
            duration = detail.get('AbilityDuration')
            if duration:
                md.append(f"- **Duration:** {duration}s")

            # Upgrades
            upgrades = detail.get('Upgrades', [])
            if upgrades:
                md.append(f"- **Upgrades:**")
                for i, upgrade in enumerate(upgrades):
                    upgrade_parts = []
                    for k, v in upgrade.items():
                        upgrade_parts.append(f"{k}: {v}")
                    md.append(f"  - Level {i+1}: {', '.join(upgrade_parts)}")

            # Description from localization if available
            loc_name_key = f"{ability['key']}_name"
            loc_desc_key = f"{ability['key']}_description"
            if loc_name_key in localization:
                md.append(f"- **In-game Name:** {localization[loc_name_key]}")
            if loc_desc_key in localization:
                md.append(f"- **Description:** {localization[loc_desc_key]}")

            md.append("")

        # Weapon info
        weapon = hero.get('Weapon', {})
        if weapon:
            md.append("## Weapon")
            md.append(f"- **Name:** {weapon.get('NameKey', 'Unknown')}")
            md.append(f"- **Damage:** {weapon.get('BulletDamage', '?')}")
            md.append(f"- **Fire Rate:** {weapon.get('RoundsPerSecond', '?')} rounds/sec")
            md.append(f"- **Clip Size:** {weapon.get('ClipSize', '?')}")
            md.append(f"- **Reload Time:** {weapon.get('ReloadTime', '?')}s")
            md.append(f"- **DPS:** {weapon.get('DPS', '?')}")
            md.append(f"- **Sustained DPS:** {weapon.get('SustainedDPS', '?')}")
            md.append(f"- **Range:** {weapon.get('FalloffStartRange', '?')}m - {weapon.get('FalloffEndRange', '?')}m")
            md.append("")

        # Stats
        md.append("## Base Stats")
        md.append(f"- **Max Health:** {hero.get('MaxHealth', '?')}")
        md.append(f"- **Health Regen:** {hero.get('BaseHealthRegen', '?')}/s")
        md.append(f"- **Move Speed:** {hero.get('MaxMoveSpeed', '?')} m/s")
        md.append(f"- **Sprint Speed:** {hero.get('SprintSpeed', '?')} m/s")
        md.append(f"- **Stamina:** {hero.get('Stamina', '?')}")
        md.append(f"- **Light Melee Damage:** {hero.get('LightMeleeDamage', '?')}")
        md.append(f"- **Heavy Melee Damage:** {hero.get('HeavyMeleeDamage', '?')}")
        md.append(f"- **Bullet Resist:** {hero.get('BulletResist', '?')}%")
        md.append(f"- **Spirit Resist:** {hero.get('TechResist', '?')}%")
        md.append("")

        # Level Scaling
        scaling = hero.get('LevelScaling', {})
        if scaling:
            md.append("## Level Scaling (per level)")
            for stat, value in scaling.items():
                md.append(f"- **{stat}:** +{value}")
            md.append("")

        # Recommended items by slot (generic tiers)
        md.append("## Recommended Items")
        md.append("### Early Game (Tier 1)")
        md.append("- **Weapon:** Basic Magazine / Extended Magazine")
        md.append("- **Armor:** Healing Rite / Extra Health")
        md.append("- **Spirit:** Mystic Burst / Mystic Reach")
        md.append("")
        md.append("### Mid Game (Tier 2-3)")
        md.append("- **Weapon:** Active Reload / Kinetic Dash / Leech")
        md.append("- **Armor:** Bullet Armor / Spirit Armor / Superior Stamina")
        md.append("- **Spirit:** Improved Spirit / Boundless Spirit")
        md.append("")
        md.append("### Late Game (Tier 4)")
        md.append("- **Weapon:** Crippling Headshot / Decimator / Unstoppable")
        md.append("- **Armor:** Colossus / Divine Barrier / Metal Skin")
        md.append("- **Spirit:** Arcane Surge / Mystic Slow / Ultimate Upgrade")
        md.append("")

        # Playstyle tips
        md.append("## Playstyle Tips")
        playstyle = hero.get('Playstyle', '')
        if playstyle and playstyle in localization:
            md.append(localization[playstyle])
        else:
            md.append(f"- Play to {hero_name}'s strengths as a {str(hero.get('Type', 'hero')).lower()}")
            md.append(f"- Use abilities in combo for maximum impact")
            md.append(f"- Position based on your role: {hero.get('Role', 'flexible')}")
        md.append("")

        # Lore
        lore_key = hero.get('Lore', '')
        if lore_key and lore_key in localization:
            md.append("## Lore")
            md.append(localization[lore_key])
            md.append("")

        # Write file
        safe_name = hero_name.lower().replace(' ', '_').replace('.', '').replace("'", "").replace('&', 'and')
        output_path = OUTPUT_DIR / f"{safe_name}.md"
        with open(output_path, 'w', encoding='utf-8') as f:
            f.write('\n'.join(md))

        print(f"  -> Written to {output_path}")

    # Also generate items reference
    print("Generating items reference...")
    generate_items_reference(item_by_key, localization, OUTPUT_DIR)

    print("[OK] All guides generated!")


def generate_items_reference(item_data, localization, output_dir):
    """Generate a comprehensive items reference markdown."""
    md = ["# Deadlock Items Reference\n"]

    # Group by slot
    by_slot = {}
    for key, item in item_data.items():
        slot = item.get('Slot', 'Other')
        if slot not in by_slot:
            by_slot[slot] = []
        by_slot[slot].append((key, item))

    slot_order = ['Weapon', 'Armor', 'Spirit', 'Other']
    for slot in slot_order:
        if slot not in by_slot:
            continue
        md.append(f"## {slot} Items\n")
        for key, item in sorted(by_slot[slot], key=lambda x: x[1].get('Cost', 0) or 0):
            name = item.get('Name') or key
            cost = item.get('Cost', '?')
            tier = item.get('Tier', '?')
            desc = item.get('Description', '')

            md.append(f"### {name} (Tier {tier}, {cost} souls)")
            if desc:
                md.append(f"{desc}")
            md.append("")

            # Components
            components = item.get('Components')
            if components:
                if isinstance(components, list):
                    md.append(f"**Builds from:** {', '.join(components)}")
                else:
                    md.append(f"**Builds from:** {components}")
                md.append("")

            # Activation
            activation = item.get('Activation', '')
            if activation:
                md.append(f"**Activation:** {activation}")
                md.append("")

    with open(output_dir / "items_reference.md", 'w', encoding='utf-8') as f:
        f.write('\n'.join(md))
    print(f"  -> Written to {output_dir / 'items_reference.md'}")


if __name__ == "__main__":
    main()