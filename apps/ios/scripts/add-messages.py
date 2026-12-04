#!/usr/bin/env python3
"""Adds messages to the app's catalogs (pt-BR, en, es) from a JSON file of {key: [pt, en, es]}.

Keys are kept sorted with one-space indentation, as the catalogs are written. Refuses to overwrite a
different existing value (pass --replace to update wording on purpose).
"""
import json
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent / 'Packages/Core/Sources/Core/Resources/Localization'
LOCALES = ['pt-BR', 'en', 'es']


def main() -> None:
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    replace = '--replace' in sys.argv
    new = json.loads(pathlib.Path(args[0]).read_text(encoding='utf-8'))
    for i, locale in enumerate(LOCALES):
        path = ROOT / f'{locale}.json'
        data = json.loads(path.read_text(encoding='utf-8'))
        for key, values in new.items():
            if key in data and data[key] != values[i] and not replace:
                sys.exit(f'{locale}: {key} already exists with another value')
            data[key] = values[i]
        path.write_text(json.dumps(dict(sorted(data.items())), ensure_ascii=False, indent=1), encoding='utf-8')


if __name__ == '__main__':
    main()
