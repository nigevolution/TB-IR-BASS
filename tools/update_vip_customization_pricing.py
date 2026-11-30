#!/usr/bin/env python3
"""
Update VIP Customization Lesson Pricing across all Individual and Combo products in Cakto Members.
- Individual products: R$ 60,00 (Link: https://pay.cakto.com.br/36j8r8s_1240007)
- Combo products: R$ 100,00 (Link: https://pay.cakto.com.br/nbkxa9f_1240007)
"""

import sys
import json
import time

CUA_PATH = "/Users/elbsferreiranobre/Library/Application Support/com.nigevolution.computer-use-agent"
if CUA_PATH not in sys.path:
    sys.path.insert(0, CUA_PATH)

import safari_dom

INDIVIDUAL_CHECKOUT_URL = "https://pay.cakto.com.br/36j8r8s_1240007"
COMBO_CHECKOUT_URL = "https://pay.cakto.com.br/nbkxa9f_1240007"

HTML_TEMPLATE_INDIVIDUAL = f"""<h2><strong>Eleve seu timbre a um nível profissional sob medida</strong></h2>
<p>Os arquivos (.nam e .am4data) que você adquiriu possuem curvas de referência de altíssima qualidade. Com a <strong>Customização VIP</strong>, calibramos o arquivo exclusivamente para a resposta em frequência e dinâmica do seu contrabaixo, tipo de corda e interface de áudio.</p>
<p><br></p>
<div style="background:#fff3cd;border-left:4px solid #ffc107;padding:12px 16px;margin-bottom:16px;border-radius:4px;color:#856404;">
  <strong>⚠️ IMPORTANTE — ATENDIMENTO 100% AGENDADO:</strong><br>
  A calibração dos arquivos é um serviço personalizado e individual. O atendimento técnico para coleta das características do seu baixo e interface de áudio é realizado com <strong>dia e horário previamente agendados</strong> após a confirmação da compra.
</div>
<p><strong>Benefícios inclusos:</strong></p>
<ul>
  <li><strong>Atendimento Individual Agendado:</strong> suporte técnico exclusivo com dia e horário marcados para calibrar seu instrumento.</li>
  <li><strong>Calibração Fina Pós-Compra:</strong> ajuste de EQ, curva tonal e resposta dinâmica.</li>
  <li><strong>Otimização Dinâmica:</strong> regulagem para eliminar ruídos, cortes ou distorções no pedal/plugin NAM.</li>
  <li><strong>Entrega Personalizada:</strong> arquivo final gerado sob medida para o seu contrabaixo e interface.</li>
</ul>
<p><br></p>
<p><a href="{INDIVIDUAL_CHECKOUT_URL}" target="_blank" style="display:inline-block;padding:14px 26px;background:#f47a2a;color:#ffffff;font-weight:bold;text-decoration:none;border-radius:8px;font-size:16px;">👉 CLIQUE AQUI PARA ADQUIRIR SUA CUSTOMIZAÇÃO POR R$ 60,00</a></p>"""

HTML_TEMPLATE_COMBO = f"""<h2><strong>Eleve os timbres do seu Combo a um nível profissional sob medida</strong></h2>
<p>Os arquivos (.nam e .am4data) inclusos no seu combo possuem curvas de referência de altíssima qualidade. Com a <strong>Customização VIP Dupla</strong>, calibramos os <strong>2 instrumentos do seu combo</strong> exclusivamente para a resposta em frequência e dinâmica dos seus contrabaixos, tipos de corda e sua interface de áudio.</p>
<p><br></p>
<div style="background:#fff3cd;border-left:4px solid #ffc107;padding:12px 16px;margin-bottom:16px;border-radius:4px;color:#856404;">
  <strong>⚠️ IMPORTANTE — ATENDIMENTO 100% AGENDADO:</strong><br>
  A calibração dos arquivos é um serviço personalizado e individual para ambos os instrumentos. O atendimento técnico para coleta das características dos seus baixos e interface de áudio é realizado com <strong>dia e horário previamente agendados</strong> após a confirmação da compra.
</div>
<p><strong>Benefícios inclusos (Válido para os 2 Baixos do Combo):</strong></p>
<ul>
  <li><strong>Atendimento Individual Agendado:</strong> suporte técnico exclusivo com dia e horário marcados para calibrar seus instrumentos.</li>
  <li><strong>Calibração Fina Pós-Compra para 2 Instrumentos:</strong> ajuste de EQ, curva tonal e resposta dinâmica em ambos os perfis.</li>
  <li><strong>Otimização Dinâmica:</strong> regulagem para eliminar ruídos, cortes ou distorções no pedal/plugin NAM.</li>
  <li><strong>Entrega Personalizada:</strong> arquivos finais gerados sob medida para os seus contrabaixos e sua interface de áudio.</li>
</ul>
<p><br></p>
<p><a href="{COMBO_CHECKOUT_URL}" target="_blank" style="display:inline-block;padding:14px 26px;background:#f47a2a;color:#ffffff;font-weight:bold;text-decoration:none;border-radius:8px;font-size:16px;">👉 CLIQUE AQUI PARA ADQUIRIR SUA CUSTOMIZAÇÃO DUPLA POR R$ 100,00</a></p>"""

def run_cakto_js(js_code: str):
    wrapped_js = f"""
    (() => {{
      try {{
        {js_code}
      }} catch (err) {{
        return {{ __error: true, message: err.message, stack: err.stack }};
      }}
    }})()
    """
    res = safari_dom.eval_script(url_contains="app.cakto.com.br/dashboard", script=wrapped_js)
    if not res.get("result", {}).get("ok"):
        res = safari_dom.eval_script(url_contains="app.cakto.com.br", script=wrapped_js)
    if not res.get("result", {}).get("ok"):
        raise RuntimeError(f"Erro na execução Safari DOM: {res}")
    data = res["result"].get("data")
    if isinstance(data, dict) and data.get("__error"):
        raise RuntimeError(f"Erro no contexto Cakto: {data.get('message')}")
    return data

def get_session():
    js = """
    let csrfToken = null;
    try {
      const xhr = new XMLHttpRequest();
      xhr.open('GET', 'https://api.cakto.com.br/api/get-csrf-token/', false);
      xhr.withCredentials = true;
      xhr.send(null);
      if (xhr.status === 200) csrfToken = JSON.parse(xhr.responseText).csrfToken;
    } catch (_) {}
    return {
      csrfToken,
      accountId: localStorage.getItem('impersonatedUserId') || '3684785'
    };
    """
    return run_cakto_js(js)

def list_courses():
    js = """
    const xhr = new XMLHttpRequest();
    xhr.open('GET', 'https://api.cakto.com.br/api/members/courses/', false);
    xhr.setRequestHeader('x-cakto-account-id', '3684785');
    xhr.withCredentials = true;
    xhr.send(null);
    return JSON.parse(xhr.responseText);
    """
    return run_cakto_js(js)

def get_lesson(lesson_id: str, account_id: str):
    js = f"""
    const xhr = new XMLHttpRequest();
    xhr.open('GET', 'https://api.cakto.com.br/api/members/lessons/{lesson_id}/', false);
    xhr.setRequestHeader('x-cakto-account-id', '{account_id}');
    xhr.withCredentials = true;
    xhr.send(null);
    return JSON.parse(xhr.responseText);
    """
    return run_cakto_js(js)

def update_lesson(course_ext_id: str, lesson_id: str, payload: dict, account_id: str, csrf_token: str):
    payload_json = json.dumps(json.dumps(payload, ensure_ascii=False))
    token_js = f"'{csrf_token}'" if csrf_token else "null"
    js = f"""
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', 'https://api.cakto.com.br/api/members/{course_ext_id}/lessons/{lesson_id}/', false);
    xhr.setRequestHeader('Content-Type', 'application/json');
    xhr.setRequestHeader('x-cakto-account-id', '{account_id}');
    if ({token_js}) xhr.setRequestHeader('X-CSRFToken', {token_js});
    xhr.withCredentials = true;
    xhr.send({payload_json});
    return {{ status: xhr.status, response: xhr.responseText }};
    """
    return run_cakto_js(js)

def main():
    print("Iniciando atualização dos valores de Customização VIP na Área de Membros...")
    session = get_session()
    csrf_token = session["csrfToken"]
    account_id = session["accountId"]
    print(f"Conta: {account_id} | CSRF: {csrf_token[:15]}...")

    courses = list_courses()
    target_courses = [c for c in courses if any(k in c.get('nome', '') for k in ['Simulação', 'Combo', 'Swing Guitars'])]
    print(f"Total de produtos selecionados: {len(target_courses)}")

    updated_individual = 0
    updated_combo = 0
    errors = []

    for c in sorted(target_courses, key=lambda x: x.get("nome", "")):
        cname = c.get("nome")
        ext_id = c.get("externalId") or c.get("id")
        is_combo = "combo" in cname.lower()
        
        target_html = HTML_TEMPLATE_COMBO if is_combo else HTML_TEMPLATE_INDIVIDUAL
        expected_title = (
            "🎯 Calibração & Customização VIP (Ajuste Sob Medida - 2 Instrumentos)"
            if is_combo else
            "🎯 Calibração & Customização VIP (Ajuste Sob Medida)"
        )
        target_price_str = "R$ 100,00" if is_combo else "R$ 60,00"

        # Localiza o módulo de Customização
        modulos = c.get("modulos", [])
        custom_mod = next((m for m in modulos if "customização" in (m.get("nome") or "").lower()), None)
        if not custom_mod:
            print(f"[-] {cname}: módulo de customização não encontrado")
            continue

        mod_id = custom_mod.get("id")
        aulas = custom_mod.get("aulas", [])
        custom_lesson = next((a for a in aulas if any(k in (a.get("nome") or "").lower() for k in ["calibração", "customização"])), None)
        if not custom_lesson:
            print(f"[-] {cname}: aula de customização não encontrada no módulo")
            continue

        lesson_id = custom_lesson.get("id")
        print(f"\n[+] Atualizando {cname} [{ext_id}] -> {target_price_str}")

        try:
            detail = get_lesson(lesson_id, account_id)
            payload = {
                "nome": expected_title,
                "moduloId": mod_id,
                "posicao": detail.get("posicao") or custom_lesson.get("posicao") or 1,
                "capa": detail.get("capa") or custom_lesson.get("capa") or "https://cdn-checkout.cakto.com.br/images/f148dc52-0f2f-4574-9e06-fd94eb55155a.png",
                "video": detail.get("video") or "",
                "descricao": target_html,
                "files": [],
                "startIn": detail.get("startIn"),
                "startDays": detail.get("startDays")
            }
            res = update_lesson(ext_id, lesson_id, payload, account_id, csrf_token)
            if res.get("status") in (200, 201):
                print(f"    ✓ Sucesso! Valor definido para {target_price_str}")
                if is_combo:
                    updated_combo += 1
                else:
                    updated_individual += 1
            else:
                print(f"    ✗ Erro: {res.get('status')} {res.get('response')}")
                errors.append({"course": cname, "err": res.get("response")})
        except Exception as e:
            print(f"    ✗ Exceção: {e}")
            errors.append({"course": cname, "err": str(e)})

        time.sleep(0.3)

    print("\n" + "="*50)
    print("RESUMO DA ATUALIZAÇÃO:")
    print(f"- Total de cursos verificados: {len(target_courses)}")
    print(f"- Individuais atualizados para R$ 60,00: {updated_individual}")
    print(f"- Combos atualizados para R$ 100,00: {updated_combo}")
    print(f"- Erros: {len(errors)}")
    if errors:
        for err in errors:
            print(f"  * {err}")
    print("="*50)

if __name__ == "__main__":
    main()
