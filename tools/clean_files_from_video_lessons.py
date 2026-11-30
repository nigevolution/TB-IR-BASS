#!/usr/bin/env python3
"""
Clean Files from Video Lessons across ALL IR Products in Cakto Members.
1. Removes .wav files from 'VIDEO AULA TANK-B' (and other video lessons),
   since files now live exclusively in the dedicated '📥 Download dos Arquivos de IR (WAV 24-bit)' lesson.
2. Updates 'Boas Vindas' description to point to the dedicated download lesson.
"""

import sys
import json
import time

CUA_PATH = "/Users/elbsferreiranobre/Library/Application Support/com.nigevolution.computer-use-agent"
if CUA_PATH not in sys.path:
    sys.path.insert(0, CUA_PATH)

import safari_dom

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

def get_lesson_detail(lesson_id: str, account_id: str):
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
    print("Iniciando limpeza de arquivos das videoaulas...")
    session = get_session()
    csrf_token = session["csrfToken"]
    account_id = session["accountId"]
    print(f"Conta: {account_id} | CSRF: {csrf_token[:15]}...")

    courses = list_courses()
    target_courses = [c for c in courses if any(k in c.get('nome', '') for k in ['Simulação', 'Combo', 'Swing Guitars'])]
    print(f"Total de produtos selecionados: {len(target_courses)}")

    cleaned_lessons = 0
    updated_welcome = 0
    errors = []

    for c in sorted(target_courses, key=lambda x: x.get("nome", "")):
        cname = c.get("nome")
        ext_id = c.get("externalId") or c.get("id")
        modulos = c.get("modulos", [])
        if not modulos:
            continue

        print(f"\n[+] Verificando: {cname} [{ext_id}]")

        for m in modulos:
            m_id = m.get("id")
            for a in m.get("aulas", []):
                aname = a.get("nome", "")
                aid = a.get("id")
                files = a.get("files", [])

                # 1. Limpeza de arquivos da VIDEO AULA TANK-B (ou videoaulas similares)
                is_dedicated_download = "download" in aname.lower()
                is_final_file = "arquivo final" in aname.lower()
                is_brinde = "brinde" in aname.lower() or "dmark" in aname.lower()

                if not is_dedicated_download and not is_final_file and not is_brinde:
                    if files:
                        print(f"    - Removendo arquivos de '{aname}' [{aid}] ({files})...")
                        try:
                            detail = get_lesson_detail(aid, account_id)
                            payload = {
                                "nome": detail.get("nome") or aname,
                                "moduloId": detail.get("moduloId") or m_id,
                                "posicao": detail.get("posicao") or a.get("posicao"),
                                "capa": detail.get("capa") or a.get("capa"),
                                "video": detail.get("video") or "",
                                "descricao": detail.get("descricao") or "",
                                "files": [],
                                "startIn": detail.get("startIn"),
                                "startDays": detail.get("startDays")
                            }
                            res = update_lesson(ext_id, aid, payload, account_id, csrf_token)
                            if res.get("status") in (200, 201):
                                print(f"      ✓ Arquivos removidos com sucesso!")
                                cleaned_lessons += 1
                            else:
                                print(f"      ✗ Erro: {res.get('status')} {res.get('response')}")
                                errors.append({"course": cname, "lesson": aname, "err": res.get("response")})
                        except Exception as e:
                            print(f"      ✗ Exceção: {e}")
                            errors.append({"course": cname, "lesson": aname, "err": str(e)})
                        time.sleep(0.3)

                # 2. Atualização do texto da aula 'Boas Vindas'
                if "boas vindas" in aname.lower() or "boas-vindas" in aname.lower():
                    try:
                        detail = get_lesson_detail(aid, account_id)
                        desc = detail.get("descricao") or ""
                        if "IMPORTANTE: OS ARQUIVOS DO PRODUTO ESTÃO DISPONÍVEIS NA VIDEO AULA TANK-B" in desc:
                            print(f"    - Atualizando texto de aviso em '{aname}' [{aid}]...")
                            new_desc = desc.replace(
                                "IMPORTANTE: OS ARQUIVOS DO PRODUTO ESTÃO DISPONÍVEIS NA VIDEO AULA TANK-B",
                                'IMPORTANTE: OS ARQUIVOS DE IR DO PRODUTO ESTÃO DISPONÍVEIS NA AULA "📥 Download dos Arquivos de IR (WAV 24-bit)"'
                            )
                            payload = {
                                "nome": detail.get("nome") or aname,
                                "moduloId": detail.get("moduloId") or m_id,
                                "posicao": detail.get("posicao") or a.get("posicao"),
                                "capa": detail.get("capa") or a.get("capa"),
                                "video": detail.get("video") or "",
                                "descricao": new_desc,
                                "files": detail.get("files") or [],
                                "startIn": detail.get("startIn"),
                                "startDays": detail.get("startDays")
                            }
                            res = update_lesson(ext_id, aid, payload, account_id, csrf_token)
                            if res.get("status") in (200, 201):
                                print(f"      ✓ Texto de aviso atualizado!")
                                updated_welcome += 1
                            else:
                                print(f"      ✗ Erro: {res.get('status')} {res.get('response')}")
                        time.sleep(0.3)
                    except Exception as e:
                        print(f"    ✗ Exceção ao atualizar Boas Vindas: {e}")

    print("\n" + "="*50)
    print("RESUMO DA LIMPEZA:")
    print(f"- Total de cursos verificados: {len(target_courses)}")
    print(f"- Videoaulas limpas (arquivos removidos): {cleaned_lessons}")
    print(f"- Aulas de Boas-Vindas atualizadas com novo aviso: {updated_welcome}")
    print(f"- Erros: {len(errors)}")
    if errors:
        for err in errors:
            print(f"  * {err}")
    print("="*50)

if __name__ == "__main__":
    main()
