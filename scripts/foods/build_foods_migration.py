"""Builds sql/011_foods_taco_ibge.sql from the two official publications.

  python build_foods_migration.py Taco_4a_edicao_2011.xls liv50002.pdf > ../../sql/011_foods_taco_ibge.sql

Needs xlrd and pymupdf. Sources:
  TACO 4a edicao (NEPA/Unicamp, 2011), original spreadsheet, 597 foods.
  IBGE POF 2008-2009, Tabelas de Composicao Nutricional (biblioteca.ibge.gov.br, liv50002.pdf).

Nothing is estimated here. A nutrient the source leaves out is left out; "Tr" (trace) is 0.
"""
import collections
import json
import re
import sys
import unicodedata

import pymupdf
import xlrd

# ---------------------------------------------------------------- TACO

TACO_MAIN = {
    2: "moisture_g", 4: "energy_kj", 7: "cholesterol_mg", 10: "ash_g", 11: "calcium_mg",
    12: "magnesium_mg", 14: "manganese_mg", 15: "phosphorus_mg", 16: "iron_mg",
    18: "potassium_mg", 19: "copper_mg", 20: "zinc_mg", 21: "retinol_mcg",
    22: "vitamin_a_re_mcg", 23: "vitamin_a_rae_mcg", 24: "thiamine_mg",
    25: "riboflavin_mg", 26: "pyridoxine_mg", 27: "niacin_mg", 28: "vitamin_c_mg",
}
TACO_FATTY = {
    2: "saturated_g", 3: "monounsaturated_g", 4: "polyunsaturated_g",
    5: "fa_12_0_g", 6: "fa_14_0_g", 7: "fa_16_0_g", 8: "fa_18_0_g", 9: "fa_20_0_g",
    10: "fa_22_0_g", 11: "fa_24_0_g", 13: "fa_14_1_g", 14: "fa_16_1_g", 15: "fa_18_1_g",
    16: "fa_20_1_g", 17: "linoleic_g", 18: "linolenic_g", 19: "fa_20_4_g",
    20: "fa_20_5_g", 21: "fa_22_5_g", 22: "fa_22_6_g", 23: "trans_18_1_g", 24: "trans_18_2_g",
}
TACO_AMINO = {
    2: "tryptophan_g", 3: "threonine_g", 4: "isoleucine_g", 5: "leucine_g", 6: "lysine_g",
    7: "methionine_g", 8: "cystine_g", 9: "phenylalanine_g", 10: "tyrosine_g", 12: "valine_g",
    13: "arginine_g", 14: "histidine_g", 15: "alanine_g", 16: "aspartic_acid_g",
    17: "glutamic_acid_g", 18: "glycine_g", 19: "proline_g", 20: "serine_g",
}

# Seeds from migration 008 that are this exact TACO food: same row id, official values.
# taco number: (old slug, friendly name, aliases kept from the seed)
SEEDS = {
    3: ("taco-arroz-branco", "Arroz branco cozido", ["arroz", "rice"]),
    7: ("taco-aveia", "Aveia em flocos", ["aveia", "oats"]),
    52: ("taco-pao-forma", "Pão de forma integral", ["pao integral", "pao de forma", "fatia"]),
    53: ("taco-pao-frances", "Pão francês", ["pao", "pao frances", "bread"]),
    88: ("taco-batata-doce", "Batata doce cozida", ["batata doce", "batata"]),
    163: ("taco-abacate", "Abacate", ["abacate", "avocado"]),
    164: ("taco-abacaxi", "Abacaxi", ["abacaxi", "pineapple", "fruta"]),
    168: ("taco-acai", "Açaí puro (sem xarope)", ["acai"]),
    182: ("taco-banana-prata", "Banana prata", ["banana", "fruta"]),
    214: ("taco-laranja", "Laranja pera", ["laranja", "orange", "fruta"]),
    222: ("taco-maca", "Maçã Fuji", ["maca", "apple", "fruta"]),
    226: ("taco-mamao", "Mamão papaia", ["mamao", "papaya", "fruta"]),
    231: ("taco-manga", "Manga Tommy", ["manga", "mango", "fruta"]),
    239: ("taco-morango", "Morango", ["morango", "strawberry", "fruta"]),
    317: ("taco-salmao", "Salmão grelhado", ["salmao", "peixe"]),
    377: ("taco-patinho", "Patinho grelhado", ["patinho", "carne", "beef"]),
    410: ("taco-peito-frango", "Peito de frango grelhado", ["frango", "peito de frango", "chicken"]),
    448: ("taco-iogurte-natural", "Iogurte natural", ["iogurte", "yogurt"]),
    461: ("taco-queijo-minas", "Queijo minas frescal", ["queijo minas", "queijo", "frescal"]),
    463: ("taco-mussarela", "Queijo muçarela", ["mussarela", "mucarela", "queijo mussarela", "queijo"]),
    561: ("taco-feijao", "Feijão carioca cozido", ["feijão", "beans"]),
    488: ("taco-ovo", "Ovo de galinha cozido", ["ovo", "ovos", "ovo cozido", "egg"]),
}

# TACO prints "*" (analysis under review) for every macro of these; IBGE publishes them.
# 450, 457 and 458 come from the IBGE rows below. No source has 591 (green coconut pulp).
TACO_WITHOUT_DATA = {450, 457, 458, 591}
TACO_ALCOHOL = {472: 31.1, 474: 3.6}

TACO_EXTRA_ALIASES = {
    40: ["macarrão cru", "espaguete cru"], 39: ["miojo"],
    90: ["batata chips"], 91: ["batata cozida"], 93: ["batata frita"],
    459: ["leite em pó integral"], 456: ["leite em pó desnatado"],
    490: ["ovo frito"], 489: ["ovo cru"], 486: ["clara de ovo cozida"], 487: ["gema de ovo cozida"],
    537: ["strogonoff de carne", "estrogonofe de carne"],
    538: ["strogonoff de frango", "estrogonofe de frango"],
    542: ["macarrão à bolonhesa", "espaguete à bolonhesa"], 584: ["tofu"],
    588: ["castanha de caju"], 589: ["castanha do pará"], 472: ["cachaça", "pinga"],
    474: ["cerveja"], 473: ["garapa", "caldo de cana"], 478: ["água de coco"], 471: ["café preto"],
}

TACO_GROUPS = {
    "Cereais e derivados": "Carboidratos",
    "Verduras, hortaliças e derivados": "Verduras e legumes",
    "Frutas e derivados": "Frutas",
    "Gorduras e óleos": "Gorduras",
    "Pescados e frutos do mar": "Proteínas",
    "Carnes e derivados": "Proteínas",
    "Leite e derivados": "Laticínios",
    "Bebidas (alcoólicas e não alcoólicas)": "Bebidas",
    "Ovos e derivados": "Proteínas",
    "Produtos açucarados": "Doces",
    "Miscelâneas": "Industrializados",
    "Outros alimentos industrializados": "Industrializados",
    "Alimentos preparados": "Pratos prontos",
    "Leguminosas e derivados": "Carboidratos",
    "Nozes e sementes": "Gorduras",
}
# First match wins over the group.
TACO_RULES = [
    (r"^Batata, frita, tipo chips|^Caldo de ", "Industrializados"),
    (r"^Biscoito, doce|^Bolo|^Curau|^Canjica, com|^Paçoca|^Pé-de-moleque", "Doces"),
    (r"^Óleo|^Azeite|^Toucinho|^Amendoim", "Gorduras"),
    (r"^(Pastel, de|Lasanha|Coxinha|Croquete|Empada|Quibe)", "Pratos prontos"),
    (r"^(Batata|Mandioca|Inhame|Cará|Polvilho|Fécula|Farinha|Pão|Biscoito|Pinhão|Pupunha|Nhoque)\b", "Carboidratos"),
    (r"^Soja", "Proteínas"),
]
TACO_FRUIT_RULES = [(r"\bsuco\b", "Bebidas"), (r"\bdoce\b|\bcalda\b", "Doces")]

TACO_TYPOS = [
    ("Lingüiça", "Linguiça"), ("mingnon", "mignon"), ("aguardente 1", "aguardente"),
    ("pilsen 2", "pilsen"), ("/10minutos", " por 10 minutos"), ("65%de", "65% de"),
    ("Geléia", "Geleia"), ("Atemóia", "Atemoia"), (",cozido", ", cozido"), ("Pêra", "Pera"), ("pêra", "pera"),
]

# ---------------------------------------------------------------- IBGE

IBGE_TABLES = {
    2: ["cholesterol_mg", "saturated_g", "monounsaturated_g", "polyunsaturated_g", "linoleic_g",
        "linolenic_g", "trans_g", "sugar_g", "added_sugar_g"],
    3: ["calcium_mg", "magnesium_mg", "manganese_mg", "phosphorus_mg", "iron_mg", "sodium_mg",
        "added_sodium_mg", "potassium_mg", "copper_mg", "zinc_mg", "selenium_mcg"],
    4: ["retinol_mcg", "vitamin_a_rae_mcg", "thiamine_mg", "riboflavin_mg", "niacin_mg",
        "niacin_ne_mg", "pyridoxine_mg", "vitamin_b12_mcg", "folate_dfe_mcg", "vitamin_d_mcg",
        "vitamin_e_mg", "vitamin_c_mg"],
}
IBGE_PREPARATIONS = {
    2: "cozido", 3: "grelhado", 4: "assado", 5: "frito", 6: "empanado", 7: "refogado",
    8: "ao molho vermelho", 9: "ao molho branco", 10: "ao alho e óleo", 11: "com manteiga ou óleo",
    12: "ao vinagrete", 13: "ensopado", 14: "em mingau", 15: "em sopa", 99: "",
}
# Preparations worth finding by name when IBGE publishes the same numbers for them.
IBGE_SAME_AS_ALIAS = {2, 3, 4, 5, 7, 13}
# The publication fills most "raw" rows with cooked food. TACO has the real raw values.
IBGE_RAW = 1
# Parentheses that name the same food. The others list fillings, cuts or exceptions.
IBGE_SYNONYMS = {
    "batata-baroa", "cará", "acelga", "jardineira", "seleta", "maxixe", "aipo", "fruta-de-conde",
    "taberebá", "jamburão", "rapadura", "lagarto redondo", "acém", "capa de filé", "pururuca",
    "siri", "aguardente de mandioca", "chocolate em creme",
}
# Published values that do not describe the food named (pulp dried, chocolate as hard candy...).
IBGE_MISLEADING = re.compile(
    r"^(Açaí|Juçara|Jussara|Bombom.*|Beijo de moça|Café da manhã|Fruta \(não especificada\))$")

IBGE_GROUPS = {
    "63": ("Cereais e leguminosas", "Carboidratos"),
    "64": ("Hortaliças tuberosas", "Carboidratos"),
    "65": ("Farinhas, féculas e massas", "Carboidratos"),
    "66": ("Cocos, castanhas e nozes", "Gorduras"),
    "67": ("Hortaliças folhosas, frutosas e outras", "Verduras e legumes"),
    "68": ("Frutas", "Frutas"),
    "69": ("Açúcares e produtos de confeitaria", "Doces"),
    "70": ("Sais e condimentos", "Industrializados"),
    "71": ("Carnes e vísceras", "Proteínas"),
    "72": ("Pescados e frutos do mar", "Proteínas"),
    "74": ("Pescados e frutos do mar", "Proteínas"),
    "76": ("Pescados e frutos do mar", "Proteínas"),
    "77": ("Enlatados e conservas", "Verduras e legumes"),
    "78": ("Aves e ovos", "Proteínas"),
    "79": ("Laticínios", "Laticínios"),
    "80": ("Panificados", "Carboidratos"),
    "81": ("Carnes industrializadas", "Proteínas"),
    "82": ("Bebidas não alcoólicas e infusões", "Bebidas"),
    "83": ("Bebidas alcoólicas", "Bebidas"),
    "84": ("Óleos e gorduras", "Gorduras"),
    "85": ("Miscelâneas", "Pratos prontos"),
    "88": ("Miscelâneas", "Verduras e legumes"),
}
IBGE_RULES = {
    "63": [(r"linhaça|^Amendoim", "Gorduras"), (r"^Soja|soja", "Proteínas")],
    "64": [(r"^(Beterraba|Cenoura$|Nabo|Rabanete|Açafrão|Quicaré)", "Verduras e legumes")],
    "65": [(r"^(Bife vegetal|Carne |Pasta de soja)", "Proteínas"), (r"Amendoim", "Gorduras"),
           (r"^(Sustagem|Complemento|Proteína)", "Suplementos"),
           (r"pizza|pastel|^Macarrão com", "Pratos prontos")],
    "66": [(r"^(Pinhão|Pupunha|Castanha portuguesa|Castanha-da-índia)", "Carboidratos"),
           (r"^(Butiá|Buriti|Bacaba|Bacabuçu|Patauá|Tucumã|Uaçaí)", "Frutas")],
    "69": [(r"^Amendoim (apimentado|cozido)|^Pasta de amendoim", "Gorduras"),
           (r"^(Sarolho|Beiju)", "Carboidratos"), (r"^(Barra de cereais|Adoçante)", "Industrializados"),
           (r"^(Toddynho|Milk shake)", "Bebidas"), (r"[Dd]iet shake", "Suplementos")],
    "70": [(r"^(Hortelã|Coentro|Vinagrete|Tomate seco)", "Verduras e legumes"), (r"^Gergelim", "Gorduras")],
    "77": [(r"^(Feijoada|Cozido|Strogonoff|Yakissoba$|Feijão)", "Pratos prontos"), (r"sopa", "Industrializados"),
           (r"[Cc]arne|presunt|galinha|Almôndega|[Kk]itute|Presunt|Fiambre|Salsicha|Sardinha|Atum|peixe|Salmão", "Proteínas")],
    "79": [(r"^(Manteiga|Margarina)", "Gorduras"), (r"^(Leite de soja|Ades)", "Bebidas"), (r"^Tofu", "Proteínas"),
           (r"^Chantilly", "Doces")],
    "80": [(r"salgadas", "Pratos prontos"), (r"^(Chips|Baconzitos|Presuntinho)", "Industrializados"),
           (r"doce|^Bolo|^Panetone|^Chineque|de mel|^Sonho|^Rocambole|^Cuca|recheada|recheado|Waf+er|^Alfajor"
            r"|^Filh|^Brevidade|^Sequilho|^Solda|^Tareco|^Tareço|^Quebra|^Cavaco|^Amidomil|^Angusor", "Doces")],
    "85": [(r"^(Suco|Vitamina|Refresco|Café$|Café com leite|Café tipo|Chocolate$)", "Bebidas"),
           (r"^(Canjica|Mungunzá|Curau|Bolinho de coco|Gemada)", "Doces"),
           (r"^(Pipoca|Milho cozido|Mingau|Angu|Polenta|Farofa|Pirão|Pão com (manteiga|margarina))", "Carboidratos"),
           (r"^(Batata pal|Salgadinho)", "Industrializados"), (r"^(Galeto|Costela|Churrasco|Torresmo)", "Proteínas"),
           (r"^Salada de frutas", "Frutas"), (r"^(Outros legumes|Abóbora com|Salada ou verdura)", "Verduras e legumes")],
}
IBGE_TYPOS = [
    ("aRomãtizado", "aromatizado"), ("Pépino", "Pepino"), ("Café da manha", "Café da manhã"),
    ("Abobora", "Abóbora"), ("Figado", "Fígado"), ("Míudo", "Miúdo"), ("Sprit ", "Sprite "),
    ("calabreza", "calabresa"), ("Garapá", "Garapa"), ("natura )", "natura)"), ("liquido", "líquido"),
    ("Waffer", "Wafer"), ("Acaja", "Acajá"), ("role cru", "rolê cru"), ("d´", "d'"),
]
# ibge (code, preparation): (seed slug in migration 008, new slug, name, aliases)
IBGE_SEEDS = {
    (7903601, 99): ("taco-leite-desnatado", "leite-desnatado", "Leite desnatado", ["leite", "milk", "leite de vaca desnatado UHT"]),
    (6503401, 2): ("taco-macarrao", "macarrao", "Macarrão cozido", ["macarrão", "massa", "espaguete cozido"]),
    (6803901, 99): ("taco-uva", "uva", "Uva", ["uvas", "grape", "fruta"]),
}
IBGE_EXTRA_ALIASES = {
    (7900101, 99): ["leite integral", "leite"], (7901201, 99): ["iogurte sabor abacaxi", "iogurte de frutas"],
    (7903702, 99): ["leite semidesnatado"],
}

FEMININE = re.compile(
    r"^(Couve|Carne|Parte|Suã|Mão|Vagem|Pá|Mini pizza|[\wÀ-ÿ]+a)\b")


def plain(text):
    text = unicodedata.normalize("NFD", text.lower())
    return "".join(c for c in text if not unicodedata.combining(c))


def food_key(text):
    """Comparison key: no accents, commas, small words, "raw" or gender."""
    words = re.findall(r"[a-z0-9]+", plain(text))
    words = [re.sub(r"(cozid|frit|assad|grelhad|refogad)[oa]s?$", r"\1", w) for w in words]
    return " ".join(sorted(w for w in words if w not in {"de", "do", "da", "cru", "crua", "com", "e", "em"}))


def unique(items, name):
    seen, out = {name.lower()}, []
    for item in items:
        item = re.sub(r"\s+", " ", item).strip(" ,")
        if item and item.lower() not in seen:
            seen.add(item.lower())
            out.append(item)
    return out


def fix(text, typos):
    for wrong, right in typos:
        text = text.replace(wrong, right)
    text = re.sub(r"\s+", " ", text).strip()
    return text[0].upper() + text[1:]


def number(cell):
    """Float, 0 for trace, None when the source has no value."""
    if isinstance(cell, (int, float)):
        return float(cell)
    text = cell.strip().strip("'").lstrip(",") if "02" in cell else cell.strip()
    if text.lower() == "tr":
        return 0.0
    if text in {"", "*", "NA", "-"}:
        return None
    return float(text.replace(".", "").replace(",", ".") if "," in text else text)


def tidy(value, digits):
    if value is None:
        return None
    # Half up, like the printed table. Analyses by difference can end slightly below zero.
    scale = 10 ** digits
    value = max(0, int(value * scale + 0.5 + 1e-9)) / scale if value > 0 else 0
    return int(value) if value == int(value) else value


def nutrients(pairs):
    return {key: tidy(value, 3) for key, value in pairs if value is not None}


# ---------------------------------------------------------------- readers

def taco_aliases(number_, name):
    words = name.replace(",", "")
    out = [words]
    parts = [p.strip() for p in name.split(",")]
    if parts[:2] == ["Carne", "bovina"]:
        out.append(" ".join(parts[2:]))
    elif parts[0] in {"Frango", "Porco", "Peru"} and len(parts) > 2:
        out.append(f"{parts[1]} de {parts[0].lower()} " + " ".join(parts[2:]))
    elif parts[0] == "Arroz" and "tipo" in parts[1]:
        out.append("arroz branco " + parts[2])
    noise = r" (com gordura|sem gordura|com pele|sem pele|com casca|fresco|inteiro|de vaca|por 10 minutos|infusão \d+%|vaca)\b"
    out += [re.sub(noise, "", text) for text in out]
    out += [re.sub(r" (cru|crua)$", "", text) for text in out if re.search(r" crua?$", text)] \
        if not re.match(r"Carne|Frango|Porco|Peru|Ovo|Arroz|Feijão|Macarrão", name) else []
    return out + TACO_EXTRA_ALIASES.get(number_, [])


def read_taco(path):
    book = xlrd.open_workbook(path)
    main, fatty, amino = book.sheets()[:3]

    def extra(sheet, columns):
        found = {}
        for i in range(sheet.nrows):
            row = sheet.row_values(i)
            if isinstance(row[0], float):
                found[int(row[0])] = [(name, number(row[col])) for col, name in columns.items()]
        return found

    fatty, amino = extra(fatty, TACO_FATTY), extra(amino, TACO_AMINO)
    group, rows = None, []
    for i in range(main.nrows):
        row = main.row_values(i)
        if not isinstance(row[0], float):
            if str(row[0]).strip() in TACO_GROUPS:
                group = str(row[0]).strip()
            continue
        n = int(row[0])
        if n in TACO_WITHOUT_DATA:
            continue
        macros = [row[3], row[5], row[8], row[6]]
        if any(str(cell).strip() == "*" for cell in macros):
            raise SystemExit(f"TACO {n} has no published macros")
        missing_ok = {"NA"} | ({""} if n in TACO_ALCOHOL else set())
        if any(isinstance(c, str) and c.strip() not in missing_ok | {"Tr"} for c in macros):
            raise SystemExit(f"TACO {n}: unexpected macros {macros}")
        kcal, protein, carbs, fat = [number(cell) or 0 for cell in macros]
        name = fix(row[1], TACO_TYPOS)
        category = TACO_GROUPS[group]
        rules = TACO_FRUIT_RULES if category == "Frutas" else TACO_RULES
        category = next((c for pattern, c in rules if re.search(pattern, name)), category)
        aliases = taco_aliases(n, name)
        slug = f"taco-{n:03d}"
        if n in SEEDS:
            slug, friendly, kept = SEEDS[n]
            aliases = kept + [name] + aliases
            name = friendly
        detail = [(key, number(row[col])) for col, key in TACO_MAIN.items()]
        detail += fatty.get(n, []) + amino.get(n, [])
        if n in TACO_ALCOHOL:
            detail.append(("alcohol_g", TACO_ALCOHOL[n]))
        rows.append(dict(
            slug=slug, source_code=f"taco-{n}", source_group=group, name=name,
            aliases=unique(aliases, name), category=category, source="taco",
            kcal=tidy(kcal, 0), protein=tidy(protein, 1), carbs=tidy(carbs, 1), fat=tidy(fat, 1),
            fiber=tidy(number(row[9]), 1), sodium=tidy(number(row[17]), 0),
            nutrients=nutrients(detail)))
    return rows


def read_ibge_tables(path):
    value = re.compile(r"-|\(?-?[\d. ]*\d+,\d+\)?|\d+")
    tables, current = collections.defaultdict(dict), None
    book = pymupdf.open(path)
    for page in range(35, len(book)):
        text = book[page].get_text()
        title = re.search(r"Tabela (\d) - ", text)
        if title:
            current = int(title.group(1))
        if current not in {1, 2, 3, 4, 5}:
            continue
        tokens, j = [line.strip() for line in text.split("\n")], 0
        while j < len(tokens):
            if not re.fullmatch(r"\d{7}", tokens[j]):
                j += 1
                continue
            code, k, name = int(tokens[j]), j + 1, []
            while k < len(tokens) and not re.fullmatch(r"\d{1,2}", tokens[k]):
                name.append(tokens[k])
                k += 1
            if k == len(tokens):
                break
            preparation, k, label = int(tokens[k]), k + 1, []
            while k < len(tokens) and not value.fullmatch(tokens[k]):
                label.append(tokens[k])
                k += 1
            values = []
            while k < len(tokens) and value.fullmatch(tokens[k]) and not re.fullmatch(r"\d{7}", tokens[k]):
                values.append(tokens[k])
                k += 1
            tables[current][code, preparation] = (" ".join(name), " ".join(label), values)
            j = k
    return tables


def strip_etc(name):
    """Drops lists such as "(preto, mulatinho, roxo, etc.)"."""
    return re.sub(r"\s*\([^)]*etc\.?[^)]*\)", "", name)


def ibge_name(base, preparation):
    word = IBGE_PREPARATIONS[preparation]
    if re.search(r"o$", word) and " " not in word and FEMININE.match(base):
        word = word[:-1] + "a"
    return f"{base} {word}".strip()


def read_ibge(path, taco_rows, report):
    tables = read_ibge_tables(path)
    for table, width in ((1, 5), (2, 9), (3, 11), (4, 12)):
        if len(tables[table]) != 1971 or any(len(v[2]) != width for v in tables[table].values()):
            raise SystemExit(f"IBGE table {table} was not read completely")
    taco_kcal = collections.defaultdict(list)
    for row in taco_rows:
        for text in [row["name"], *row["aliases"]]:
            taco_kcal[food_key(text)].append(row["kcal"])

    by_food = collections.defaultdict(dict)
    for (code, preparation), (name, _, values) in tables[1].items():
        by_food[code][preparation] = (fix(name, IBGE_TYPOS), values)
    base_names = {(strip_etc(n), p): v for preps in by_food.values() for p, (n, v) in preps.items()}

    rows = []
    for code, preparations in by_food.items():
        group, default_category = IBGE_GROUPS[str(code)[:2]]
        # Same food, same numbers, other preparation: one row is enough.
        plain_first = str(code).startswith("68") or "izza" in str(preparations)
        order = sorted(preparations, key=lambda p: (p != (99 if plain_first else 2), p))
        seen = {}
        for preparation in order:
            name, printed = preparations[preparation]
            key = (code, preparation)
            if preparation == IBGE_RAW:
                continue
            detail = [pair for table, columns in IBGE_TABLES.items()
                      for pair in zip(columns, map(number, tables[table][key][2]))]
            fingerprint = tuple(printed)
            if fingerprint in seen:
                if preparation in IBGE_SAME_AS_ALIAS and seen[fingerprint] is not None:
                    row = seen[fingerprint]
                    base = re.sub(r"\s*\([^)]*\)", "", name)
                    row["aliases"] = unique(row["aliases"] + [ibge_name(base, preparation)], row["name"])
                report["same values as another preparation"] += 1
                continue
            seen[fingerprint] = None
            if IBGE_MISLEADING.match(name):
                report["misleading values"] += 1
                continue
            regular = re.sub(r" orgânic[oa]\b", "", name)
            if regular != name and base_names.get((strip_etc(regular), preparation)) == printed:
                report["organic, same values"] += 1
                continue
            kcal, protein, fat, carbs, fiber = map(number, printed)
            if kcal is None:
                report["no energy published"] += 1
                continue
            if None in (protein, fat, carbs) and not str(code).startswith("83"):
                # "-" is only read as zero when the other macros already explain the energy.
                explained = 4 * (protein or 0) + 4 * (carbs or 0) + 9 * (fat or 0)
                if abs(explained - kcal) > max(15, 0.15 * kcal):
                    report["macro missing"] += 1
                    report.setdefault("macro missing names", []).append((name, printed))
                    continue
            base = strip_etc(name)
            full = ibge_name(base, preparation)
            reference = tables[5].get(key, ("", "", []))[1]
            if str(code).startswith("63") and preparation == 99 and "cozid" not in full \
                    and re.search(r"cooked|boiled|cozid", reference):
                full += ", cozida" if FEMININE.match(full) else ", cozido"
            # TACO analysed the same food: keep only TACO.
            if key not in IBGE_SEEDS and any(
                    abs(other - kcal) <= max(15, 0.25 * kcal) for other in taco_kcal.get(food_key(full), [])):
                report["already in TACO"] += 1
                continue
            aliases = [full.replace(",", ""), ibge_name(re.sub(r"\s*\([^)]*\)", "", base), preparation)]
            aliases += [text for text in re.findall(r"\(([^)]*)\)", name) if text in IBGE_SYNONYMS]
            aliases += [re.sub(r" de vaca\b| de qualquer (sabor|marca|tipo)( ou sabor)?", "", full)]
            aliases += IBGE_EXTRA_ALIASES.get(key, [])
            slug = f"ibge-{code}-{preparation:02d}"
            if key in IBGE_SEEDS:
                _, slug, friendly, kept = IBGE_SEEDS[key]
                aliases, full = kept + [full] + aliases, friendly
            category = next((c for pattern, c in IBGE_RULES.get(str(code)[:2], []) if re.search(pattern, name)),
                            default_category)
            sodium = dict(detail)["sodium_mg"]
            seen[fingerprint] = dict(
                slug=slug, source_code=f"ibge-{code}-{preparation}", source_group=group, name=full,
                aliases=unique(aliases, full), category=category, source="ibge",
                kcal=tidy(kcal, 1), protein=tidy(protein or 0, 1), carbs=tidy(carbs or 0, 1),
                fat=tidy(min(fat or 0, 100), 1), fiber=tidy(fiber, 1), sodium=tidy(sodium, 1),
                nutrients=nutrients(pair for pair in detail if pair[0] != "sodium_mg"))
            rows.append(seen[fingerprint])
    # Two IBGE codes can end with the same name.
    taken, kept_rows = {plain(row["name"]) for row in taco_rows}, []
    for row in rows:
        if plain(row["name"]) in taken:
            report.setdefault("repeated name", []).append(row["name"])
            continue
        taken.add(plain(row["name"]))
        kept_rows.append(row)
    return kept_rows


HEADER = """\
-- 011: catalogo completo de alimentos. TACO 4a edicao (NEPA/Unicamp, 2011) e
-- IBGE POF 2008-2009 (Tabelas de Composicao Nutricional dos Alimentos Consumidos no Brasil).
-- Generated by scripts/foods/build_foods_migration.py. Do not edit the data by hand.

ALTER TABLE foods DROP CONSTRAINT IF EXISTS foods_source_check;
ALTER TABLE foods ADD CONSTRAINT foods_source_check CHECK (source IN (
  'seed', 'taco', 'ibge', 'openfoodfacts', 'photo_scan', 'manual', 'ai_estimate'
));

ALTER TABLE foods
  ADD COLUMN IF NOT EXISTS source_code TEXT,
  ADD COLUMN IF NOT EXISTS source_group TEXT,
  ADD COLUMN IF NOT EXISTS nutrients_per_100g JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE UNIQUE INDEX IF NOT EXISTS idx_foods_source_code
  ON foods (source_code) WHERE source_code IS NOT NULL;

-- Seeds of migration 008 that are not TACO foods. Same rows, so meal_logs.food_id stays valid.
UPDATE foods SET slug = SUBSTRING(slug FROM 6), source = 'seed', updated_at = NOW()
WHERE slug IN (%s)
  AND owner_user_id IS NULL AND couple_id IS NULL;

INSERT INTO foods (
  slug, source_code, source_group, name, aliases, category, source, kcal_per_100g,
  protein_per_100g, carbs_per_100g, fat_per_100g, fiber_per_100g, sodium_mg_per_100g,
  nutrients_per_100g
)
SELECT
  slug, source_code, source_group, name, ARRAY(SELECT jsonb_array_elements_text(aliases)), category,
  source, kcal, protein, carbs, fat, fiber, sodium, nutrients
FROM jsonb_to_recordset($foods$[
"""
FOOTER = """
]$foods$::jsonb) AS f(
  slug TEXT, source_code TEXT, source_group TEXT, name TEXT, aliases JSONB, category TEXT,
  source TEXT, kcal NUMERIC, protein NUMERIC, carbs NUMERIC, fat NUMERIC, fiber NUMERIC,
  sodium NUMERIC, nutrients JSONB
)
ON CONFLICT (slug) DO UPDATE SET
  source_code = EXCLUDED.source_code,
  source_group = EXCLUDED.source_group,
  name = EXCLUDED.name,
  aliases = EXCLUDED.aliases,
  category = EXCLUDED.category,
  source = EXCLUDED.source,
  kcal_per_100g = EXCLUDED.kcal_per_100g,
  protein_per_100g = EXCLUDED.protein_per_100g,
  carbs_per_100g = EXCLUDED.carbs_per_100g,
  fat_per_100g = EXCLUDED.fat_per_100g,
  fiber_per_100g = EXCLUDED.fiber_per_100g,
  sodium_mg_per_100g = EXCLUDED.sodium_mg_per_100g,
  nutrients_per_100g = EXCLUDED.nutrients_per_100g,
  updated_at = NOW()
WHERE foods.owner_user_id IS NULL AND foods.couple_id IS NULL;
"""


def main():
    report = collections.Counter()
    taco = read_taco(sys.argv[1])
    ibge = read_ibge(sys.argv[2], taco, report)
    renamed = [old for old, *_ in IBGE_SEEDS.values()] + ["taco-tapioca", "taco-tilapia"]
    print(HEADER % ", ".join(f"'{slug}'" for slug in renamed), end="")
    print(",\n".join(json.dumps(row, ensure_ascii=False, separators=(",", ":")) for row in taco + ibge), end="")
    print(FOOTER, end="")
    print(f"TACO {len(taco)}, IBGE {len(ibge)}", json.dumps(report, ensure_ascii=False, indent=1), file=sys.stderr)


if __name__ == "__main__":
    main()
