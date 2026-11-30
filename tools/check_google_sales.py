import json

path = "/Users/elbsferreiranobre/.gemini/antigravity/brain/1f5f3b0a-bfd4-4bc7-b324-6c326888fb38/.system_generated/steps/6167/output.txt"
with open(path, "r", encoding="utf-8") as f:
    data = json.load(f)

count = data.get("count", 0)
results = data.get("results", [])
print(f"Total pedidos pagos retornados: {len(results)} de {count}")

google_orders = []
other_sources = {}

for o in results:
    oid = o.get("id")
    ref = o.get("refId")
    amt = o.get("amount")
    paid = o.get("paidAt")
    prod = (o.get("product") or {}).get("name") if isinstance(o.get("product"), dict) else o.get("product")
    utm_src = (o.get("utm_source") or "").lower()
    utm_med = (o.get("utm_medium") or "").lower()
    src = (o.get("src") or "").lower()
    sck = (o.get("sck") or "").lower()
    
    source_str = f"utm_source={utm_src} | src={src} | sck={sck}"
    other_sources[source_str] = other_sources.get(source_str, 0) + 1
    
    if "google" in utm_src or "google" in src or "google" in sck or "google" in utm_med:
        google_orders.append({
            "refId": ref,
            "product": prod,
            "amount": amt,
            "paidAt": paid,
            "utm_source": utm_src,
            "utm_medium": utm_med,
            "src": src,
            "sck": sck
        })

print(f"\nVendas identificadas com origem Google: {len(google_orders)}")
for g in google_orders:
    print("  *", g)

print("\nDistribuição das origens de tráfego nos pedidos pagos:")
for s, c in sorted(other_sources.items(), key=lambda x: -x[1]):
    print(f"  {s}: {c} venda(s)")
