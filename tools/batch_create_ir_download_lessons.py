#!/usr/bin/env python3
"""
Batch Create IR Download Lesson across ALL products in Cakto Members.
Creates a dedicated '📥 Download dos Arquivos de IR (WAV 24-bit)' lesson
in Module 1 of each simulation and combo product with the corresponding .wav IR files attached.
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

def make_description_html(course_name: str, files: list) -> str:
    files_list_html = "".join([f"<li><strong>Arquivo</strong>: <code>{f.replace('.wav', '')}</code></li>" for f in files])
    return f"""<h2><strong>📥 Download dos Arquivos de IR (WAV 24-bit)</strong></h2>
<p>Parabéns pela aquisição das simulações oficiais <strong>TB-BASS IR</strong> ({course_name})!</p>
<p>O seu arquivo de IR em alta fidelidade está disponível para download imediato nos anexos desta aula.</p>
<p><br></p>
<div style="background:#f8f9fa;border-left:4px solid #1890ff;padding:16px;border-radius:4px;margin-bottom:16px;">
  <p><strong>⚠️ INSTRUÇÕES RÁPIDAS (PASSO A PASSO):</strong></p>
  <ol>
    <li><strong>Baixe o arquivo de IR</strong> no anexo desta aula no seu celular ou computador.</li>
    <li><strong>Dê apenas um clique (ou toque)</strong> para abrir/salvar o arquivo pronto com terminação <strong>.wav</strong>.</li>
    <li><strong>Carregue na pedaleira</strong>: abra o aplicativo do seu equipamento (como <strong>M-EFCS</strong> para Tank-B, <strong>CubeSuite</strong>, etc.) e importe o arquivo para o slot desejado.</li>
  </ol>
</div>
<p><br></p>
<div style="background:#f1f5f9;border-left:4px solid #10b981;padding:16px;border-radius:4px;margin-bottom:16px;">
  <p><strong>ℹ️ ESPECIFICAÇÕES DO ARQUIVO:</strong></p>
  <ul>
    <li><strong>Formato</strong>: WAV 24-bit de alta fidelidade (acesso imediato).</li>
    {files_list_html}
    <li><strong>Compatibilidade</strong>: Tank-B, Tank-B V2, Cuvave Cube Baby, Zoom, Mooer, Ampero, NUX, Strymon Iridium, plugins e DAWs.</li>
    <li><strong>Arquivos NAM e AM4</strong>: disponíveis na aula "Arquivo Final" (liberação em 7 dias).</li>
  </ul>
</div>
<p><br></p>
<p><strong>🎥 Precisa de ajuda para carregar?</strong></p>
<p>Assista aos tutoriais em vídeo nas outras aulas deste módulo. Se precisar de suporte individual, <a href="https://wa.me/message/3QND546Y75L3M1" target="_blank" style="color:#25d366;font-weight:bold;">clique aqui para falar no WhatsApp Oficial</a>.</p>"""

def main():
    print("Iniciando verificação de cursos...")
    session = get_session()
    csrf_token = session["csrfToken"]
    account_id = session["accountId"]
    print(f"Conta: {account_id} | CSRF: {csrf_token[:15]}...")

    courses = list_courses()
    target_courses = [c for c in courses if any(k in c.get('nome', '') for k in ['Simulação', 'Combo', 'Swing Guitars'])]
    print(f"Total de produtos selecionados: {len(target_courses)}")

    created_count = 0
    skipped_count = 0
    failed = []

    for c in target_courses:
        cname = c.get("nome")
        ext_id = c.get("externalId") or c.get("id")
        mod1 = c.get("modulos", [])[0] if c.get("modulos") else None
        if not mod1:
            print(f"[-] {cname}: sem módulos")
            continue
        
        mod1_id = mod1.get("id")
        aulas = mod1.get("aulas", [])
        
        # Verifica se já tem aula de download
        existing_download = next((a for a in aulas if "download" in (a.get("nome") or "").lower()), None)
        if existing_download:
            print(f"[OK] {cname}: já possui aula de download ({existing_download.get('id')})")
            skipped_count += 1
            continue
        
        # Encontra os arquivos .wav do produto (excluindo DMARK que é brinde)
        wav_files = []
        for a in aulas:
            for f in a.get("files", []):
                if f.endswith(".wav") and "DMARK" not in f and f not in wav_files:
                    wav_files.append(f)
        
        if not wav_files:
            # Fallback: se não achou nos arquivos, procura em DMARK ou usa lista
            for a in aulas:
                for f in a.get("files", []):
                    if f.endswith(".wav") and f not in wav_files:
                        wav_files.append(f)

        print(f"\n[+] Processando {cname} [{ext_id}]...")
        print(f"    Arquivos IR: {wav_files}")
        
        desc_html = make_description_html(cname, wav_files)
        capa = mod1.get("aulas", [{}])[0].get("capa") or "https://cdn-checkout.cakto.com.br/images/f148dc52-0f2f-4574-9e06-fd94eb55155a.png"
        
        lesson_payload = {
            "moduloId": mod1_id,
            "nome": "📥 Download dos Arquivos de IR (WAV 24-bit)",
            "posicao": 2,
            "capa": capa,
            "descricao": desc_html,
            "files": wav_files,
            "startIn": None,
            "startDays": None,
            "video": ""
        }
        
        payload_json = json.dumps(json.dumps(lesson_payload, ensure_ascii=False))
        token_js = f"'{csrf_token}'" if csrf_token else "null"
        
        create_js = f"""
        const xhr = new XMLHttpRequest();
        xhr.open('POST', 'https://api.cakto.com.br/api/members/{ext_id}/lessons/', false);
        xhr.setRequestHeader('Content-Type', 'application/json');
        xhr.setRequestHeader('x-cakto-account-id', '{account_id}');
        if ({token_js}) xhr.setRequestHeader('X-CSRFToken', {token_js});
        xhr.withCredentials = true;
        xhr.send({payload_json});
        return {{ status: xhr.status, response: xhr.responseText }};
        """
        
        try:
            res = run_cakto_js(create_js)
            if res.get("status") in (200, 201):
                lesson_data = json.loads(res.get("response", "{}"))
                new_lesson_id = lesson_data.get("id")
                print(f"    ✓ Criada aula ID: {new_lesson_id}")
                
                # Ajusta posicao para 2
                time.sleep(0.3)
                reorder_payload = json.dumps(json.dumps({
                    "moduloId": mod1_id,
                    "posicao": 2,
                    "nome": "📥 Download dos Arquivos de IR (WAV 24-bit)"
                }, ensure_ascii=False))
                
                reorder_js = f"""
                const xhr = new XMLHttpRequest();
                xhr.open('PUT', 'https://api.cakto.com.br/api/members/{ext_id}/lessons/{new_lesson_id}/', false);
                xhr.setRequestHeader('Content-Type', 'application/json');
                xhr.setRequestHeader('x-cakto-account-id', '{account_id}');
                if ({token_js}) xhr.setRequestHeader('X-CSRFToken', {token_js});
                xhr.withCredentials = true;
                xhr.send({reorder_payload});
                return {{ status: xhr.status, response: xhr.responseText }};
                """
                run_cakto_js(reorder_js)
                print(f"    ✓ Posição ajustada para 2 (topo)")
                created_count += 1
            else:
                print(f"    ✗ Falha ao criar: {res.get('status')} {res.get('response')}")
                failed.append({"course": cname, "error": res.get("response")})
        except Exception as e:
            print(f"    ✗ Erro: {e}")
            failed.append({"course": cname, "error": str(e)})
        
        time.sleep(0.4)

    print("\n" + "="*50)
    print(f"RESUMO FINAL:")
    print(f"- Total de cursos verificados: {len(target_courses)}")
    print(f"- Aulas criadas: {created_count}")
    print(f"- Já continham a aula: {skipped_count}")
    print(f"- Falhas: {len(failed)}")
    if failed:
        for f in failed:
            print(f"  * {f['course']}: {f['error']}")
    print("="*50)

if __name__ == "__main__":
    main()
