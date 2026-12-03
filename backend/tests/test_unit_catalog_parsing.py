"""Unit: парсер отчётов сканера, резолвер названий и сканер MapData.sav (без БД)."""
from __future__ import annotations

import struct
import subprocess
import sys
from dataclasses import dataclass, field

import pytest

from app.domain.catalog.mapdata import parse_map_data
from app.domain.catalog.parsers import InventoryInputLimitError, ParsedLine, parse_inventory_payload
from app.domain.catalog.resolve import CatalogIndex, lookup_key


class TestParsers:
    def test_long_untrusted_lines_do_not_block_the_parser(self):
        # A separate process keeps a regression from hanging the whole test run.
        script = """
import json
from app.domain.catalog.parsers import InventoryInputLimitError, parse_inventory_payload
line = 'a - ' * 80000 + ' X: 1 Y: 2,broken'
for payload in (line + '\\nBandages,5', json.dumps([line]), 'Bandages,' + '9' * 10000):
    try:
        parse_inventory_payload(payload)
    except InventoryInputLimitError:
        pass
    else:
        raise AssertionError('oversized record accepted')
"""
        completed = subprocess.run(
            [sys.executable, "-c", script], capture_output=True, text=True, timeout=5
        )
        assert completed.returncode == 0, completed.stderr

    def test_long_json_report_with_short_entries_is_accepted(self):
        import json

        payload = json.dumps([{"name": "Bandages", "count": 1}] * 100)
        assert len(payload) > 2000
        assert len(parse_inventory_payload(payload)) == 100

    def test_too_many_rows_are_rejected(self):
        with pytest.raises(InventoryInputLimitError):
            parse_inventory_payload('Bandages,1\n' * 2001)

    def test_scanner_report_skips_header_and_reads_units(self):
        text = (
            "Clanshead Valley - The King - Морской порт - Public - X: 0.49 Y: 0.38,2026.09.20-08.25.33\n"
            "Бинты (Ящик),12\n"
            "Basic Materials,300\n"
        )
        assert parse_inventory_payload(text) == [
            ParsedLine(name="Бинты", count=12, unit="crate"),
            ParsedLine(name="Basic Materials", count=300, unit="unit"),
        ]

    def test_arrow_colon_and_free_formats(self):
        text = "• Rifle -> 5 ящ.\nКровь: 7 шт\nSoldier Supplies 40"
        assert parse_inventory_payload(text) == [
            ParsedLine(name="Rifle", count=5, unit="crate"),
            ParsedLine(name="Кровь", count=7, unit="unit"),
            ParsedLine(name="Soldier Supplies", count=40, unit="unit"),
        ]

    def test_json_array_and_dict(self):
        assert parse_inventory_payload('[{"name": "Rifle", "count": 3, "unit": "шт"}]') == [
            ParsedLine(name="Rifle", count=3, unit="unit"),
        ]
        assert parse_inventory_payload('{"items": {"Бинты": 4}}') == [
            ParsedLine(name="Бинты", count=4, unit="crate"),
        ]

    def test_stockpiler_json_keys(self):
        payload = '{"items": [{"CodeName": "Bandages", "Quantity": 12, "Crated?": true},' \
                  ' {"CodeName": "RifleAmmo", "Quantity": 40, "Crated?": false}]}'
        assert parse_inventory_payload(payload) == [
            ParsedLine(name="Bandages", count=12, unit="crate"),
            ParsedLine(name="RifleAmmo", count=40, unit="unit"),
        ]

    def test_unknown_json_shape_is_empty_not_garbage(self):
        assert parse_inventory_payload('[{"foo": "bar", "baz": 3}]') == []

    def test_garbage_is_ignored(self):
        assert parse_inventory_payload("просто текст без чисел\n\n") == []


@dataclass
class Item:
    code: str
    name: str
    english_name: str
    aliases: list[str] = field(default_factory=list)


class TestResolve:
    index = CatalogIndex.build([
        Item("LightArtilleryAmmo", "120мм снаряды", "120mm", ["120-мм"]),
        Item("Bandages", "Бинты", "Bandages"),
        Item("RifleW", "Винтовка", "Rifle"),
        Item("ATLaunchedGrenadeW", "Гранатомёт", "B2 Varsi Anti-Tank Grenade"),
        Item("FortWeatherStationPart", "Детали метеостанции", "Weather Station Parts"),
        Item("ATAmmo", "68мм", "68mm"),
        Item("FieldATDamageW", "Balfour Rampart 68mm", "Balfour Rampart 68mm"),
    ])

    def test_lookup_key_normalizes(self):
        assert lookup_key("Ёлка (Ящик)") == "елка"

    def test_exact_by_code_name_alias(self):
        assert self.index.resolve("Bandages") == "Bandages"
        assert self.index.resolve("бинты (ящик)") == "Bandages"
        assert self.index.resolve("120-мм") == "LightArtilleryAmmo"

    def test_fuzzy_and_unknown(self):
        assert self.index.resolve("120мм снаряды HE") == "LightArtilleryAmmo"
        assert self.index.resolve("Кот") is None

    def test_fuzzy_respects_word_boundaries(self):
        # «Titan» (линкор) не должен находиться внутри «An[ti-Tan]k Grenade»
        assert self.index.resolve("Titan") is None
        assert self.index.resolve("Weather Station") == "FortWeatherStationPart"

    def test_game_client_calibers_and_coverage(self):
        # «-мм» русского клиента = «mm»; полевое орудие не превращается в снаряды
        assert self.index.resolve("Balfour Rampart 68-мм") == "FieldATDamageW"
        assert self.index.resolve("68-мм (Ящик)") == "ATAmmo"
        assert self.index.resolve("Unknown Rampart 68-мм") is None


class TestMapData:
    @staticmethod
    def _entry(code: str, value: int, terminated: bool = True) -> bytes:
        name = code.encode() + (b"\x00" if terminated else b"")
        return name + b"..." + b"Int16Property" + b"\x00" * 9 + struct.pack("<h", value) + b"\x00" * 20

    def test_strict_pass(self):
        buf = b"junk" + self._entry("Bandages", 12) + self._entry("RifleW", 3)
        result = parse_map_data(buf, ["Bandages", "RifleW", "Missing"])
        assert result.strict is True
        assert result.counts == {"Bandages": 12, "RifleW": 3}

    def test_soft_pass_when_strict_finds_nothing(self):
        buf = self._entry("Bandages", 5, terminated=False)
        result = parse_map_data(buf, ["Bandages"])
        assert result.strict is False
        assert result.counts == {"Bandages": 5}
