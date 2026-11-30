#!/usr/bin/env python3
"""
Setup Black Friday Courses in Cakto Members.
Configures all 4 Black Friday combo courses with:
- Módulo 1 (9 lessons: Boas Vindas, Telegram, Download IR WAV, Video Tank-B, Video MK300, Video Cuvave, Arquivo Final, Brinde DMARK, Video AM4 Tank-B)
- Módulo 2 (1 lesson: Customização VIP Sob Medida)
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
      csrfToken: csrfToken,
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

def add_module(ext_id: str, module_name: str, csrf_token: str, account_id: str):
    payload = json.dumps({"modulos": [{"nome": module_name, "capa": ""}]}, ensure_ascii=False)
    js = f"""
    const xhr = new XMLHttpRequest();
    xhr.open('POST', 'https://api.cakto.com.br/api/members/{ext_id}/modules/', false);
    xhr.setRequestHeader('Content-Type', 'application/json');
    xhr.setRequestHeader('x-cakto-account-id', '{account_id}');
    xhr.setRequestHeader('Accept', 'application/json, text/plain, */*');
    xhr.setRequestHeader('X-CSRFToken', '{csrf_token}');
    xhr.withCredentials = true;
    xhr.send(JSON.stringify({payload}));
    return {{ status: xhr.status, response: xhr.responseText }};
    """
    return run_cakto_js(js)

def add_lesson(ext_id: str, payload: dict, csrf_token: str, account_id: str):
    payload_json = json.dumps(json.dumps(payload, ensure_ascii=False))
    js = f"""
    const xhr = new XMLHttpRequest();
    xhr.open('POST', 'https://api.cakto.com.br/api/members/{ext_id}/lessons/', false);
    xhr.setRequestHeader('Content-Type', 'application/json');
    xhr.setRequestHeader('x-cakto-account-id', '{account_id}');
    xhr.setRequestHeader('Accept', 'application/json, text/plain, */*');
    xhr.setRequestHeader('X-CSRFToken', '{csrf_token}');
    xhr.withCredentials = true;
    xhr.send({payload_json});
    return {{ status: xhr.status, response: xhr.responseText }};
    """
    return run_cakto_js(js)

def make_ir_download_html(combo_name: str, files: list) -> str:
    files_list_html = "".join([f"<li><strong>Arquivo</strong>: <code>{f.replace('.wav', '')}</code></li>" for f in files])
    return f"""<h2><strong>📥 Download dos Arquivos de IR (WAV 24-bit)</strong></h2>
<p>Parabéns pela aquisição das simulações oficiais <strong>TB-BASS IR</strong> ({combo_name})!</p>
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

def make_vip_html(instruments_count: int, checkout_url: str = "https://pay.cakto.com.br/nbkxa9f_1240007") -> str:
    n_str = f"{instruments_count} instrumentos" if instruments_count > 1 else "instrumento"
    price_str = "R$ 100,00" if instruments_count > 1 else "R$ 60,00"
    return f"""<h2><strong>Eleve os timbres do seu Combo a um nível profissional sob medida</strong></h2>
<p>Os arquivos (.nam e .am4data) inclusos no seu combo possuem curvas de referência de altíssima qualidade. Com a <strong>Customização VIP</strong>, calibramos os <strong>{n_str} do seu combo</strong> exclusivamente para a resposta em frequência e dinâmica dos seus contrabaixos, tipos de corda e sua interface de áudio.</p>
<p><br></p>
<div style="background:#fff3cd;border-left:4px solid #ffc107;padding:12px 16px;margin-bottom:16px;border-radius:4px;color:#856404;">
  <strong>⚠️ IMPORTANTE — ATENDIMENTO 100% AGENDADO:</strong><br>
  A calibração dos arquivos é um serviço personalizado e individual para todos os instrumentos do combo. O atendimento técnico para coleta das características dos seus baixos e interface de áudio é realizado com <strong>dia e horário previamente agendados</strong> após a confirmação da compra.
</div>
<p><strong>Benefícios inclusos (Válido para os {n_str} do Combo):</strong></p>
<ul>
  <li><strong>Atendimento Individual Agendado:</strong> suporte técnico exclusivo com dia e horário marcados para calibrar seus instrumentos.</li>
  <li><strong>Calibração Fina Pós-Compra para {n_str}:</strong> ajuste de EQ, curva tonal e resposta dinâmica em todos os perfis.</li>
  <li><strong>Otimização Dinâmica:</strong> regulagem para eliminar ruídos, cortes ou distorções no pedal/plugin NAM.</li>
  <li><strong>Entrega Personalizada:</strong> arquivos finais gerados sob medida para os seus contrabaixos e sua interface de áudio.</li>
</ul>
<p><br></p>
<p><a href="{checkout_url}" target="_blank" style="display:inline-block;padding:14px 26px;background:#f47a2a;color:#ffffff;font-weight:bold;text-decoration:none;border-radius:8px;font-size:16px;">👉 CLIQUE AQUI PARA ADQUIRIR SUA CUSTOMIZAÇÃO POR {price_str}</a></p>"""

# Combos definitions
COMBOS_DATA = [
    {
        "combo_id": "Combo 1",
        "name": "Combo Black Friday 1 - Fender Ultra + Sadowsky",
        "ext_id": "712d427f-dffc-4013-99a6-5b12b53aaa54",
        "inst_count": 2,
        "wav_files": [
            "ce738333ffdb49f-FENDER ULTRA 2 HIFI.wav",
            "3b25ede1b856458-SADOWSKY METROLINE HIFI.wav"
        ],
        "final_files": [
            "6520940ea820427-FENDER ULTRA 2 HIFI.nam",
            "ee82036c7eda4e7-FENDER ULTRA 2 HIFI.am4Data",
            "e32576ec4739499-SADOWSKY METROLINE HIFI.nam",
            "7eb9df3114f5469-SADOWSKY METROLINE HIFI.am4Data"
        ]
    },
    {
        "combo_id": "Combo 2",
        "name": "Combo Black Friday 2 - Music Man + TRB + Ken Smith",
        "ext_id": "d97ba6ab-ef32-4044-92b1-529ab019e733",
        "inst_count": 3,
        "wav_files": [
            "ef9d359b97a4453-MUSIC MAN HIFI.wav",
            "04f232d5c7e54ff-TRB - JP2 HIFI.wav",
            "254f60599ea7452-TRB JP2 A.wav",
            "9802c230c18c460-KEN SMITH HIFI.wav"
        ],
        "final_files": [
            "7404206aeedc4f5-MUSIC MAN HIFI.nam",
            "deb35a39910e438-MUSIC MAN HIFI.am4Data",
            "631c08f2dc7d45c-TRB - JP2 HIFI.nam",
            "8b4cf56750ce446-TRB - JP2 HIFI.am4Data",
            "401ce42a31f147e-KEN SMITH HIFI.nam",
            "0a5c0226ffc0450-KEN SMITH HIFI.am4Data"
        ]
    },
    {
        "combo_id": "Combo 3",
        "name": "Combo Black Friday 3 - MTD + Fodera + Mayones",
        "ext_id": "52febf44-17f1-49a4-ac5f-baeb2c3cc25a",
        "inst_count": 3,
        "wav_files": [
            "d0169a49216a441-MTD 535-24 HIFI.wav",
            "dd53992abe7e46b-FODERA HIFI.wav",
            "81863ea15c264bc-MAYONES JABBA HIFI.wav"
        ],
        "final_files": [
            "b8eb79135e124c9-MTD 535-24 HIFI.nam",
            "32952e056fe04c7-MTD 535-24 HIFI.am4Data",
            "1f50174a55cf414-FODERA HIFI.nam",
            "14c015454b15406-FODERA HIFI.am4Data",
            "63d17f985705433-MAYONES JABBA HIFI.nam",
            "46ebbe7698514f6-MAYONES JABBA HIFI.am4Data"
        ]
    },
    {
        "combo_id": "Combo 4",
        "name": "Combo Black Friday 4 - Bass Mods + Sadowsky M5 + Swing",
        "ext_id": "1ca97487-9829-4b86-b097-63f14e8b5826",
        "inst_count": 3,
        "wav_files": [
            "52ece2381c1d42b-BASS MODS HIFI.wav",
            "85f80219cc2d41e-SADOWSKY M5 HIFI.wav",
            "90d725ce5d484a2-SWING GUITARS JAZZ DELUXE HIFI.wav"
        ],
        "final_files": [
            "e3d7cfd77e71401-BASS MODS HIFI.nam",
            "e0b3dc8b6df7474-BASS MODS HIFI.am4Data",
            "dc1af28d1a56419-SADOWSKY M5 HIFI.nam",
            "6dfddc7b6328490-SADOWSKY M5 HIFI.am4Data",
            "806a229a9b1e4fc-SWING GUITARS JAZZ DELUXE HIFI.nam",
            "c52746ffa9aa4a7-SWING GUITARS JAZZ DELUXE HIFI.am4Data"
        ]
    }
]

DMARK_BRINDE_FILES = [
    "098fda42283042a-DMARK HIFI.wav",
    "66e366eb48444d3-DMARK HIFI.nam",
    "37ee7bf0f1194ec-DMARK HIFI.am4Data"
]

DEFAULT_CAPA = "https://cdn-checkout.cakto.com.br/images/f148dc52-0f2f-4574-9e06-fd94eb55155a.png"

CUVAVE_DESC = """<h2><strong>⚠️ OBSERVAÇÃO OBRIGATÓRIA NA IMPORTAÇÃO (CUVAVE):</strong></h2>
<p>Ao carregar o seu arquivo de IR no aplicativo <strong>Cube Suite</strong>, este passo precisa estar <strong>SEMPRE SINCRONIZADO</strong> para o timbre funcionar corretamente:</p>
<p><br></p>
<p>👉 <strong>O número selecionado no módulo IR CAB e no campo IMPORT TO devem ser SEMPRE EXATAMENTE IGUAIS, independente do número ou posição que você escolher.</strong></p>
<p><br></p>
<p><strong>Exemplo prático:</strong> A posição 7 é apenas um exemplo. Se você escolher no <strong>IMPORT TO</strong> a posição <strong>7</strong>, o módulo <strong>IR CAB</strong> tem que estar obrigatoriamente no número <strong>7</strong>. Se escolher a posição 1, ambos devem estar no 1; se escolher a posição 9, ambos no 9.</p>
<p><br></p>
<p>Se os dois números estiverem diferentes, a pedaleira não salvará nem tocará o IR no preset correto. Mantenha ambos rigorosamente sincronizados no mesmo número!</p>"""

def main():
    print("Iniciando configuração dos Cursos de Black Friday na Área de Membros...")
    session = get_session()
    csrf_token = session["csrfToken"]
    account_id = session["accountId"]
    print(f"Sessão obtida: Conta {account_id} | CSRF: {csrf_token[:15]}...")

    for combo in COMBOS_DATA:
        ext_id = combo["ext_id"]
        cname = combo["name"]
        print(f"\n=======================================================")
        print(f"Processando: {cname} [{ext_id}]")
        print(f"=======================================================")

        # Atualiza lista de cursos
        time.sleep(0.5)
        courses = list_courses()
        course = next((c for c in courses if c.get("externalId") == ext_id), None)
        if not course:
            print(f"[-] Curso não encontrado para {ext_id}")
            continue

        modulos = course.get("modulos", [])
        
        # 1. Garantir Módulo 1
        mod1 = next((m for m in modulos if "Módulo 1" in (m.get("nome") or "")), None)
        if not mod1:
            print("[+] Criando Módulo 1...")
            m_res = add_module(ext_id, "Módulo 1", csrf_token, account_id)
            print(f"    Status: {m_res.get('status')}")
            time.sleep(0.5)
            courses = list_courses()
            course = next(c for c in courses if c.get("externalId") == ext_id)
            mod1 = next(m for m in course.get("modulos", []) if "Módulo 1" in (m.get("nome") or ""))

        mod1_id = mod1["id"]
        mod1_aulas = mod1.get("aulas", [])
        existing_m1_names = {a.get("nome") for a in mod1_aulas}
        print(f"[i] Módulo 1 ID: {mod1_id} | Aulas existentes: {len(existing_m1_names)}")

        # 2. Garantir Módulo 2 ("🚀 Customização VIP Sob Medida")
        mod2 = next((m for m in course.get("modulos", []) if "Customização VIP" in (m.get("nome") or "")), None)
        if not mod2:
            print("[+] Criando Módulo 2 (🚀 Customização VIP Sob Medida)...")
            m_res = add_module(ext_id, "🚀 Customização VIP Sob Medida", csrf_token, account_id)
            print(f"    Status: {m_res.get('status')}")
            time.sleep(0.5)
            courses = list_courses()
            course = next(c for c in courses if c.get("externalId") == ext_id)
            mod2 = next(m for m in course.get("modulos", []) if "Customização VIP" in (m.get("nome") or ""))

        mod2_id = mod2["id"]
        mod2_aulas = mod2.get("aulas", [])
        existing_m2_names = {a.get("nome") for a in mod2_aulas}
        print(f"[i] Módulo 2 ID: {mod2_id} | Aulas existentes: {len(existing_m2_names)}")

        # 3. Lista de Aulas do Módulo 1 no padrão exato
        lessons_m1 = [
            {
                "nome": "Boas Vindas",
                "posicao": 1,
                "capa": DEFAULT_CAPA,
                "video": "https://youtube.com/shorts/t9E1Yb0_wpc?feature=share",
                "files": [],
                "startIn": None,
                "startDays": None,
                "descricao": '<p>SUPORTE:</p><p><br></p><p><a href="https://wa.me/message/3QND546Y75L3M1" rel="noopener noreferrer" target="_blank">https://wa.me/message/3QND546Y75L3M1</a></p><p><br></p><h2><strong>📁 IMPORTANTE: OS ARQUIVOS DE IR DO PRODUTO ESTÃO DISPONÍVEIS NA AULA "📥 Download dos Arquivos de IR (WAV 24-bit)".</strong></h2>'
            },
            {
                "nome": "Telegram",
                "posicao": 2,
                "capa": DEFAULT_CAPA,
                "video": "https://youtube.com/shorts/igvSf2iEX0E?si=dbjX4sB29Vl-lnfJ",
                "files": [],
                "startIn": "immediately",
                "startDays": 0,
                "descricao": '<h3><a href="https://t.me/+d2-b98z31ZA1ODZh" rel="noopener noreferrer" target="_blank">CLIQUE AQUI PARA ENTRAR</a></h3>'
            },
            {
                "nome": "📥 Download dos Arquivos de IR (WAV 24-bit)",
                "posicao": 3,
                "capa": DEFAULT_CAPA,
                "video": "",
                "files": combo["wav_files"],
                "startIn": None,
                "startDays": None,
                "descricao": make_ir_download_html(cname, combo["wav_files"])
            },
            {
                "nome": "VIDEO AULA TANK-B",
                "posicao": 4,
                "capa": DEFAULT_CAPA,
                "video": "https://youtu.be/ZW-sc7VGR58",
                "files": [],
                "startIn": "immediately",
                "startDays": 0,
                "descricao": ""
            },
            {
                "nome": "VIDEO AULA MK300",
                "posicao": 5,
                "capa": DEFAULT_CAPA,
                "video": "https://youtu.be/EuxWFZZ7HA0",
                "files": [],
                "startIn": None,
                "startDays": None,
                "descricao": ""
            },
            {
                "nome": "VIDEO AULA CUVAVE",
                "posicao": 6,
                "capa": DEFAULT_CAPA,
                "video": "https://www.youtube.com/watch?v=o-BfRDqeFhs",
                "files": [],
                "startIn": None,
                "startDays": None,
                "descricao": CUVAVE_DESC
            },
            {
                "nome": "Arquivo Final",
                "posicao": 7,
                "capa": DEFAULT_CAPA,
                "video": "",
                "files": combo["final_files"],
                "startIn": "after_days",
                "startDays": 7,
                "descricao": "<p>Arquivos finais de alta resolução (NAM e AM4) dos instrumentos inclusos no seu combo liberados para o seu setup.</p>"
            },
            {
                "nome": "🎁 Brinde - DMARK HIFI",
                "posicao": 8,
                "capa": DEFAULT_CAPA,
                "video": "",
                "files": DMARK_BRINDE_FILES,
                "startIn": "after_days",
                "startDays": 7,
                "descricao": "<p>Brinde exclusivo: DMARK HIFI em IR, NAM e AM4.</p>"
            },
            {
                "nome": "VIDEO AULA AM4 TANK-B",
                "posicao": 9,
                "capa": DEFAULT_CAPA,
                "video": "https://youtu.be/iAzauwsVY7c",
                "files": [],
                "startIn": "after_days",
                "startDays": 7,
                "descricao": ""
            }
        ]

        for lesson in lessons_m1:
            lname = lesson["nome"]
            if lname in existing_m1_names:
                print(f"    [OK] M1 - {lname} já existe")
                continue
            payload = {
                "moduloId": mod1_id,
                "nome": lname,
                "posicao": lesson["posicao"],
                "capa": lesson["capa"],
                "descricao": lesson["descricao"],
                "files": lesson["files"],
                "startIn": lesson["startIn"],
                "startDays": lesson["startDays"],
                "video": lesson["video"]
            }
            res = add_lesson(ext_id, payload, csrf_token, account_id)
            if res.get("status") in (200, 201):
                print(f"    [+] M1 - Aula criada: {lname}")
            else:
                print(f"    [!] Falha ao criar {lname}: {res.get('status')} {res.get('response')}")
            time.sleep(0.3)

        # 4. Aula do Módulo 2 (Customização VIP)
        vip_title = f"🎯 Calibração & Customização VIP (Ajuste Sob Medida - {combo['inst_count']} Instrumentos)"
        if any("Calibração" in name for name in existing_m2_names):
            print(f"    [OK] M2 - Aula VIP já existe")
        else:
            payload_vip = {
                "moduloId": mod2_id,
                "nome": vip_title,
                "posicao": 1,
                "capa": DEFAULT_CAPA,
                "descricao": make_vip_html(combo["inst_count"]),
                "files": [],
                "startIn": "after_days",
                "startDays": 7,
                "video": ""
            }
            res = add_lesson(ext_id, payload_vip, csrf_token, account_id)
            if res.get("status") in (200, 201):
                print(f"    [+] M2 - Aula criada: {vip_title}")
            else:
                print(f"    [!] Falha ao criar VIP: {res.get('status')} {res.get('response')}")
            time.sleep(0.3)

    print("\n=======================================================")
    print("VERIFICAÇÃO FINAL DE TODOS OS CURSOS DE BLACK FRIDAY:")
    print("=======================================================")
    time.sleep(1)
    final_courses = list_courses()
    for combo in COMBOS_DATA:
        c = next((x for x in final_courses if x.get("externalId") == combo["ext_id"]), None)
        if not c:
            print(f"[!] Não encontrado: {combo['name']}")
            continue
        print(f"\nCurso: {c.get('nome')}")
        for m in c.get("modulos", []):
            print(f"  Módulo: {m.get('nome')} ({len(m.get('aulas', []))} aulas)")
            for a in m.get("aulas", []):
                files_str = f" [anexos: {len(a.get('files', []))}]" if a.get("files") else ""
                vid_str = " [vídeo]" if a.get("video") else ""
                delay_str = f" [liberação: {a.get('startDays')}d]" if a.get("startDays") else ""
                print(f"    - {a.get('nome')}{files_str}{vid_str}{delay_str}")

if __name__ == "__main__":
    main()
