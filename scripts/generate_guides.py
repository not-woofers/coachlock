#!/usr/bin/env python3
"""Generate Deadlock hero guide markdown files from deadlock-wiki/deadlock-data.

Reads:  hero-data.json, ability-data.json, english.json (localization)
Writes: data/<hero>.md  (one guide per selectable hero)

Usage:
  python3 scripts/generate_guides.py <dir-with-json-files> [output-dir]
Defaults: <repo>/deadlock-data-raw -> <repo>/data
"""
import json
import os
import re
import sys
import unicodedata


def clean(text, loc=None):
    """Strip HTML tags, resolve template tokens, collapse whitespace."""
    if not text:
        return ""
    t = re.sub(r"<[^>]+>", "", str(text))
    # Resolve {g:citadel_inline_attribute:'X'} -> localized phrase
    if loc:
        def resolve(m):
            attr = re.search(r"'([^']+)'", m.group(0))
            if attr:
                phrase = loc.get(f"InlineAttribute_{attr.group(1)}")
                if phrase:
                    return str(phrase)
            return ""
        t = re.sub(r"\{g:citadel_inline_attribute:'[^']+'\}", resolve, t)
    # Remaining unresolved tokens -> dropped
    t = re.sub(r"\{[gs]:[^}]*\}", "", t)
    t = t.replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&")
    t = re.sub(r"\s+([.,;)])", r"\1", t)      # no space before punctuation
    t = re.sub(r"\(\s+\)", "", t)             # empty parens
    return re.sub(r"\s+", " ", t).strip()


def fmt_value(prop):
    """Format an ability property with its spirit/weapon scaling, if any."""
    if prop is None:
        return None
    if isinstance(prop, bool):
        return None
    if isinstance(prop, (int, float)):
        return f"{prop:g}"
    if isinstance(prop, dict):
        v = prop.get("Value")
        if v is None or isinstance(v, (dict, list)):
            return None
        s = prop.get("Scale")
        if isinstance(s, dict) and isinstance(s.get("Value"), (int, float)):
            stype = s.get("Type", "spirit")
            return f"{v:g} (+{s['Value']:g} {stype})"
        return f"{v:g}"
    return None


def gather_props(ability, loc, exclude=("Name", "Key", "IsDisabled", "Upgrades",
                                        "BehaviourBits", "ModifierContainer",
                                        "Subvis", "AbilityModifierContainer")):
    """Collect human-readable numeric/text properties of an ability."""
    out = []
    label_map = {}  # property-name -> loc key lookup is fuzzy; fall back to name
    for prop, raw in ability.items():
        if prop in exclude or prop.endswith("Modifier") or prop.endswith("Modifiers"):
            continue
        if isinstance(raw, (dict, list)):
            formatted = fmt_value(raw) if isinstance(raw, dict) else None
            if not formatted:
                continue
        elif isinstance(raw, (int, float, str)):
            formatted = f"{raw:g}" if isinstance(raw, (int, float)) else None
            if formatted is None or len(str(raw)) > 60:
                continue
        else:
            continue
        label = prop
        # Skip internal/unlocalized CamelCase props — they read as noise
        if re.fullmatch(r"[A-Z][a-zA-Z0-9]*(?:[A-Z][a-z0-9]+)+", prop):
            continue
        # Common label conventions in localization files
        for lk in (f"{prop}_label", f"{ability.get('Key','')}_{prop}",
                   f"citadel_{prop}"):
            if lk in loc:
                label = clean(loc[lk], loc) or prop
                break
        out.append(f"- **{label}:** {formatted}")
    return "\n".join(out[:12])


def ability_section(key, name, loc, ability_data, slot_num=None):
    """Render one ability with description, stats, and upgrade tiers."""
    lines = [f"### {name}" if not slot_num else f"### {slot_num}. {name}"]
    desc_key = f"{key}_desc"
    desc = clean(loc.get(desc_key, ""), loc)
    if desc:
        lines.append(desc)

    ab = ability_data.get(key, {})
    props = gather_props(ab, loc)
    if props:
        lines.append(props)

    upgrades = ab.get("Upgrades") or []
    for i, up in enumerate(upgrades[:3], start=1):
        up_desc = clean(loc.get(f"{key}_t{i}_desc", ""), loc)
        if up_desc:
            lines.append(f"- **Upgrade {i}:** {up_desc}")
        else:
            parts = []
            for k, v in up.items():
                fv = fmt_value(v) if isinstance(v, (dict, int, float)) else None
                if fv is None:
                    continue
                # Skip CamelCase internal keys unless we have a real label
                if re.fullmatch(r"[A-Z][a-zA-Z0-9]*(?:[A-Z][a-z0-9]+)+", k):
                    continue
                parts.append(f"{k}: {fv}")
            if parts:
                lines.append(f"- **Upgrade {i}:** " + "; ".join(parts))
    return "\n".join(lines)


def hero_guide(hero_key, hero, loc, ability_data):
    """Build the full markdown guide for one hero."""
    name = hero.get("Name") or clean(loc.get(f"{hero_key}", "")) or hero_key
    role = clean(loc.get(f"{hero_key}_role", ""), loc)
    playstyle = clean(loc.get(f"{hero_key}_playstyle", ""), loc)
    lore = clean(loc.get(f"{hero_key}_lore", ""), loc)[:400]

    lines = [f"# {name} — Deadlock Hero Guide", ""]

    if role:
        lines += ["## Role", role, ""]
    if playstyle:
        lines += ["## Playstyle", playstyle, ""]
    if lore:
        lines += ["## Lore (brief)", lore, ""]

    lines.append("## Abilities")
    lines.append("")
    slot_names = {1: "(1 / Q)", 2: "(2 / E)", 3: "(3 / Shift)", 4: "(4 / Ult F)"}
    for slot in sorted(hero.get("BoundAbilities", {}).keys(), key=int):
        ab = hero["BoundAbilities"][slot]
        lines.append(ability_section(ab["Key"], ab["Name"], loc, ability_data,
                                     f"{slot} {slot_names.get(int(slot), '')}"))
        lines.append("")

    # Hero stats
    stats = []
    if hero.get("MaxHealth"):
        stats.append(f"- Base HP: {hero['MaxHealth']:g}")
    if hero.get("BaseHealthRegen"):
        stats.append(f"- Health regen: {hero['BaseHealthRegen']:g}/s")
    if hero.get("MaxMoveSpeed"):
        stats.append(f"- Move speed: {hero['MaxMoveSpeed']:g} m/s")
    if hero.get("SprintSpeed"):
        stats.append(f"- Sprint speed bonus: {hero['SprintSpeed']:g}")
    if hero.get("GroundDashDistanceInMeters"):
        stats.append(f"- Ground dash: {hero['GroundDashDistanceInMeters']:g}m")
    if hero.get("AirDashDistanceInMeters"):
        stats.append(f"- Air dash: {hero['AirDashDistanceInMeters']:g}m")
    scaling = hero.get("LevelScaling") or {}
    if scaling.get("MaxHealth"):
        stats.append(f"- HP per power level: +{scaling['MaxHealth']:g}")
    if scaling.get("BulletDamage"):
        stats.append(f"- Bullet dmg per power level: +{scaling['BulletDamage']:g}")
    if stats:
        lines += ["## Hero Stats", ""] + stats + [""]

    return "\n".join(lines) + "\n"


def main():
    src = sys.argv[1] if len(sys.argv) > 1 else "deadlock-data-raw"
    out_dir = sys.argv[2] if len(sys.argv) > 2 else "data"

    with open(os.path.join(src, "hero-data.json"), encoding="utf-8") as f:
        heroes = json.load(f)
    with open(os.path.join(src, "ability-data.json"), encoding="utf-8") as f:
        abilities = json.load(f)
    with open(os.path.join(src, "english.json"), encoding="utf-8") as f:
        loc = json.load(f)

    os.makedirs(out_dir, exist_ok=True)

    count = 0
    for key, hero in heroes.items():
        if not hero.get("IsSelectable") or hero.get("IsDisabled"):
            continue
        if hero.get("InDevelopment") or hero.get("InHeroLabs"):
            continue
        name = hero.get("Name") or key
        if name.lower() in ("targetdummy", "silver (transformed)"):
            continue
        slug = name.lower().replace(" ", "_").replace("&", "and")
        slug = unicodedata.normalize("NFKD", slug).encode("ascii", "ignore").decode()
        guide = hero_guide(key, hero, loc, abilities)
        with open(os.path.join(out_dir, f"{slug}.md"), "w", encoding="utf-8",
                  newline="\n") as f:
            f.write(guide)
        count += 1

    print(f"Generated {count} hero guides in {out_dir}/")


if __name__ == "__main__":
    main()