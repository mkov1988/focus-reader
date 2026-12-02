"""
Boil the official mirror's catalog records (one RDF file per ebook, shipped
as rdf-files.tar.bz2) down to what the rights audit needs, without
unpacking the tarball to disk:

    curl -o <dir>/rdf-files.tar.bz2 https://gutenberg.pglaf.org/cache/epub/feeds/rdf-files.tar.bz2
    python3 -I scripts/rights/extract-catalog.py <dir>/rdf-files.tar.bz2

Writes scripts/rights/.catalog.json (ignored, about 15 MB):
    { "<id>": { "title", "alt", "rights", "issued", "lang": [..], "type",
                "people": [[role, name, birth, death], ..] } }
role is "aut" for dcterms:creator, else the MARC relator code the record
uses (trl translator, edt editor, aui author of introduction, ill
illustrator, com compiler, ctb contributor, ann annotator, cmm commentator,
aft author of afterword, ...). birth and death are years or null.
"""
import json, os, sys, tarfile
import xml.etree.ElementTree as ET

NS = {
    'rdf': 'http://www.w3.org/1999/02/22-rdf-syntax-ns#',
    'dcterms': 'http://purl.org/dc/terms/',
    'pgterms': 'http://www.gutenberg.org/2009/pgterms/',
    'marcrel': 'http://id.loc.gov/vocabulary/relators/',
}
MARC = '{' + NS['marcrel'] + '}'
RDF_ABOUT = '{' + NS['rdf'] + '}about'


def year(el, tag):
    v = el.findtext('pgterms:' + tag, default=None, namespaces=NS)
    try:
        return int(v) if v is not None else None
    except ValueError:
        return None


def agents(node):
    for a in node.iter('{' + NS['pgterms'] + '}agent'):
        yield (a.findtext('pgterms:name', default='', namespaces=NS), year(a, 'birthdate'), year(a, 'deathdate'))


def record(data):
    root = ET.fromstring(data)
    book = root.find('pgterms:ebook', NS)
    if book is None:
        return None, None
    bid = book.get(RDF_ABOUT, '').rsplit('/', 1)[-1]
    people = []
    for child in book:
        if child.tag == '{' + NS['dcterms'] + '}creator':
            role = 'aut'
        elif child.tag.startswith(MARC):
            role = child.tag[len(MARC):]
        else:
            continue
        for name, b, d in agents(child):
            people.append([role, name, b, d])
    langs = [v.text for v in book.findall('dcterms:language/rdf:Description/rdf:value', NS) if v.text]
    return bid, {
        'title': (book.findtext('dcterms:title', default='', namespaces=NS) or '').strip(),
        'alt': [a.text.strip() for a in book.findall('dcterms:alternative', NS) if a.text],
        'rights': (book.findtext('dcterms:rights', default='', namespaces=NS) or '').strip(),
        'issued': book.findtext('dcterms:issued', default='', namespaces=NS),
        'lang': langs,
        'type': book.findtext('dcterms:type/rdf:Description/rdf:value', default='', namespaces=NS),
        'people': people,
    }


def main():
    src = sys.argv[1]
    out = os.path.join(os.path.dirname(os.path.abspath(__file__)), '.catalog.json')
    books = {}
    with tarfile.open(src, 'r|bz2') as tar:
        for m in tar:
            if not m.isfile() or not m.name.endswith('.rdf'):
                continue
            bid, rec = record(tar.extractfile(m).read())
            if bid and rec:
                books[bid] = rec
    with open(out, 'w', encoding='utf-8') as f:
        json.dump(books, f, ensure_ascii=False, separators=(',', ':'))
    print(f'{len(books)} records -> {out}')


if __name__ == '__main__':
    main()
