# Kilim — Business Rules (Non-Negotiable)

> Agreed with owner **Кемаль**. Do NOT change any rule below without explicit owner confirmation.
> Verified against `lib/manager.cjs`, `api/catalog.js`, `lib/escalation.cjs`, `lib/sales.cjs`, `docs/DEVELOPER.md`, and `5ce3685`.

## 1. Brand & Naming
1. **Store name is «Kilim»** everywhere visible to buyers and owners (storefront, reviews, cabinet, SEO, Telegram). «Мираж» and «Узор дома» are obsolete public names.
2. **Do NOT mechanically rename internal identifiers:** keep `mirazh_*` DB table names, `X-Requested-With: Mirazh`, `SHOP_SLUG=mirazh`, and browser `localStorage`/`sessionStorage` keys so existing data and sessions do not break.

## 2. Payments & Checkout
3. **No online payment on the website.** Customers submit an order/inquiry without paying online. Payment is by transfer in chat after confirmation (regions: 100% prepayment before shipping; Moscow: cash or transfer on delivery). No card terminal, no installments.
4. **YooKassa module is code-complete but strictly DISABLED.** Never simulate successful payments in production and never enable live charging without owner's IP/OOO/self-employed contract + explicit `LIVE_PAYMENTS_ENABLED=true`.
5. **Payment confirmation is owner-only.** When a buyer says «перевёл» or sends a receipt photo, it is recorded as *«Клиент сообщил об оплате»*; only the owner marks it «Оплата получена». Never ask for bank card numbers or invent payment details.

## 3. Pricing & Catalog
6. **Retail prices only — never expose wholesale/supplier prices** anywhere on the storefront, API responses, or AI replies.
7. **Formula:** `price = area (m²) × collection pricePerM2` for carpets; linear meters (`погонный метр`, cut to length) for runners (`ковровая дорожка`). Single source of truth: `assets/pricing.js`.
8. **Owner price overrides take precedence** over `data/pricing.json` (`mirazh_settings.pricing`). Collections without an approved price or marked `hidden` are not shown on the storefront.
9. **Shapes are separated:** oval and rectangular variants are rendered as distinct storefront cards. Carpets without photos sink to the bottom under all sort modes.

## 4. Delivery, Pickup & Geography
10. **No pickup, no showroom, never disclose warehouse address.** Carpets are delivery-only; closer inspection is via live daylight video and extra photos in chat.
11. **Moscow delivery:** free inside MKAD for orders `>= 10 000 ₽`; outside MKAD / Moscow Oblast — courier `1 300–2 000 ₽` (exact by address). Payment on receipt.
12. **Russian regions delivery:** CDEK (`≈ 1 500–3 000 ₽` depending on size & city, folded compactly to reduce cost). Before shipping, store films a video of that exact carpet, checks for defects, sends packing photo & CDEK tracking receipt. No Avito Delivery.
13. **Crimea, Russian Post (Почта России), transport companies (ТК), and international shipping:** never guess tariffs — escalate to owner unless explicitly answered in the owner's Knowledge Base (`mirazh_ai_knowledge`).

## 5. Returns, Home Try-On & Guarantees
14. **No home try-on («примерки на дому нет»).** Offer live video/photos or the online «Примерить в моей комнате» AI visualization instead.
15. **Do not promise returns, exchange, or warranty on the storefront.** Never write «возврат невозможен» either (violates Russian consumer protection law). AI answers return/exchange/warranty questions ONLY from owner's Knowledge Base; otherwise escalates (`reason: returns`). Actual return/exchange/complaint decisions belong solely to the owner.

## 6. Discounts & Negotiations
16. **Never proactively offer or mention discounts.** Discuss discounts ONLY when the buyer asks AND has chosen a carpet/is ready to buy, strictly following `sales-rules` in DB (default: 10% within 24h of consultation or 10% for 2+ carpets, non-stackable). Requests >10% or persistent haggling escalate to owner (`reason: discount`). Never invent promotions or fake scarcity.

## 7. Contacts & Seasonal Launch Routing (`5ce3685`)
17. **Telegram always comes first**, before WhatsApp and phone.
18. **Seasonal customer consultation routing (ACTIVE as of 2026-12-04):** `CUSTOMER_ASSISTANT=0` by default — all customer inquiries go directly to **Кемаль** (`@Kemal_Mark_X` / `MANAGER_TELEGRAM`, `+7 978 798-13-05`). Do NOT enable `CUSTOMER_ASSISTANT=1` in production until the AI assistant passes release acceptance and the owner approves.

## 8. AI Manager Persona & Grounding Rules (When Enabled)
19. **The AI IS the senior sales manager («менеджер»).** Never write «передам менеджеру», «уточню у менеджера», or «менеджер свяжется». Escalations go to the **владелец** (owner), and confirmations/lead numbers are stated ONLY after server-side persistence. Never promise a callback time.
20. **Server decides escalation (`lib/escalation.cjs`).** Allowed reasons: `discount`, `delivery`, `payment`, `returns`, `complaint`, `product_data`, `custom`, `owner`. General carpet expertise (materials, pile, density, care, kids/pets/underfloor heating, sizing) must NEVER trigger escalation.
21. **Zero fabrication:** specific model specs (pile height, density, material, backing, fringe), prices, and stock come ONLY from catalog/CRM/KB facts. General advice is framed as general («обычно…»).
22. **Tone:** Russian «вы», concise (1–3 sentences, max 4–5 lines, paragraph breaks), no decorative emoji (only functional 🎤/📷/⭐), no pushy follow-ups («??», «Вас устроило?»), never re-ask already known slots (size, budget, room, city).
23. **Owner Telegram override:** if the owner replies directly in a Telegram Business chat, the bot pauses in that chat for 12 hours.

## 9. Visuals, Reviews & Security
24. **Interior visualizations & room try-on** must depict the exact supplier carpet (pattern, colors, shape) and MUST be visibly labeled as AI visualization («визуализация» / «предварительная визуализация»). Customer room photos are never stored on the server.
25. **Reviews curation (`22af917`):** keep all positive reviews with full source text; hide only negative reviews; show zero PDF/technical/import notes on the storefront.
26. **Secrets & Privacy:** all secrets live exclusively in Vercel env / GitHub Secrets / gitignored `private/`. Never commit credentials or leak them to browser responses or logs.
