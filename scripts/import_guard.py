"""Safety rails for the daily supplier import.

The daily sync must never turn the shop into a half-empty catalogue. Two rules are enforced here,
both testable without the supplier and without the network:

* credentials: a scheduled run without `SUPPLIER_LOGIN` / `SUPPLIER_PASSWORD` fails at once with a
  plain message instead of crashing on an `input()` prompt that nobody can answer;
* per-supplier drop guard: every supplier that was actually scraped must return at least
  `threshold` of the products it had before. A supplier page that silently renders empty (auth
  lost, layout change, network cut) is an error, not "everything is sold out".

Products keep their own `supplier` hostname, so the guard can compare like with like even when the
catalog is built from two different supplier sites.
"""

DEFAULT_THRESHOLD = 0.6
DEFAULT_MINIMUM = 20


class ImportSetupError(RuntimeError):
    """The import cannot start: credentials are missing."""


class ImportDropError(RuntimeError):
    """A supplier returned far fewer products than before: the catalogue must stay unchanged."""


def credentials(env=None):
    """(login, password) from the environment, stripped; empty strings when not configured."""
    source = env if env is not None else __import__("os").environ
    login = str(source.get("SUPPLIER_LOGIN") or "").strip()
    password = str(source.get("SUPPLIER_PASSWORD") or "").strip()
    return login, password


def require_credentials(env=None):
    """Credentials or a clear, owner-readable error. Never prompts."""
    login, password = credentials(env)
    missing = [name for name, value in (("SUPPLIER_LOGIN", login), ("SUPPLIER_PASSWORD", password)) if not value]
    if missing:
        raise ImportSetupError(
            "Не заданы секреты поставщика: " + ", ".join(missing) + ". "
            "Добавьте их в GitHub → Settings → Secrets and variables → Actions "
            "(см. docs/STOCK-SYNC.md). Каталог не изменён."
        )
    return login, password


def supplier_counts(products):
    """{supplier hostname: number of products} for a list of catalog products."""
    counts = {}
    for product in products or []:
        host = str((product or {}).get("supplier") or "").strip()
        if host:
            counts[host] = counts.get(host, 0) + 1
    return counts


def check_supplier_drops(previous, fresh, imported_hosts, threshold=DEFAULT_THRESHOLD, minimum=DEFAULT_MINIMUM):
    """Raise ImportDropError when a scraped supplier returns less than `threshold` of its own history.

    `previous` — the catalog before the import, `fresh` — only what was scraped in this run
    (before products the supplier no longer lists are restored as «Нет в наличии»).
    Suppliers with fewer than `minimum` products before are ignored: a small collection may
    legitimately change size.
    """
    before = supplier_counts(previous)
    now = supplier_counts(fresh)
    problems = []
    for host in imported_hosts or []:
        was = before.get(host, 0)
        got = now.get(host, 0)
        if got == 0:
            # A supplier we scraped and got nothing from is a broken scrape, not an empty shop.
            problems.append(f"{host}: не вернул ни одного товара")
            continue
        if was < minimum:
            continue
        if got < was * threshold:
            problems.append(f"{host}: получено {got} из {was}")
    if problems:
        raise ImportDropError(
            "Поставщик вернул слишком мало товаров (" + "; ".join(problems) + "). "
            f"Порог безопасности — {int(round(threshold * 100))}%. Каталог не изменён."
        )
    return {host: now.get(host, 0) for host in (imported_hosts or [])}
