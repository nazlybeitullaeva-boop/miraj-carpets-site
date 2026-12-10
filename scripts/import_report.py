"""Collection bookkeeping for the supplier import.

The collection of a product is the supplier's own property (KOLLEKTSIYA), copied into `collection`
by scripts/import_suppliers.py. A product name never decides the collection here.

`new_collections` compares the collections of the fresh import with the ones the previous catalog
had, so the shop can tell Kemal about genuinely new arrivals instead of everything that simply has
no retail price yet. No prices of any kind are stored in the report.
"""


def collection_stats(products):
    """{collection: {"models": n, "photos": n}} — only collections the supplier named."""
    stats = {}
    unassigned = 0
    for product in products or []:
        name = str((product or {}).get("collection") or "").strip()
        if not name:
            unassigned += 1
            continue
        row = stats.setdefault(name, {"models": 0, "photos": 0})
        row["models"] += 1
        if any((photo or {}).get("src") for photo in (product.get("photos") or [])):
            row["photos"] += 1
    return stats, unassigned


def new_collections(previous, products):
    """Collections present now and absent in `previous` (both lists of catalog products)."""
    before = {
        str((product or {}).get("collection") or "").strip()
        for product in (previous or [])
        if str((product or {}).get("collection") or "").strip()
    }
    stats, _ = collection_stats(products)
    return [
        {"name": name, "models": row["models"], "photos": row["photos"]}
        for name, row in sorted(stats.items())
        if name not in before
    ]
