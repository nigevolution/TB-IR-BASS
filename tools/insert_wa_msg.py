import sys
sys.path.insert(0, "/Users/elbsferreiranobre/Library/Application Support/com.nigevolution.computer-use-agent")
import safari_dom

message = """Fala meu amigo, tudo bem?

Aqui está o seu arquivo de IR oficial do Sadowsky Metroline Hi-Fi compactado em .ZIP:
🔗 Link de download direto (1 clique):
https://tbbassir.com.br/assets/SADOWSKY_METROLINE_HIFI.zip

⚠️ COMO DESCOMPACTAR E USAR:
1. No celular (Android / iPhone): Dê apenas 1 toque no arquivo baixado (.zip). O próprio celular já abre e extrai a pasta com o arquivo .wav dentro automaticamente. Não precisa instalar nenhum aplicativo extra.
2. No computador: Dê 2 cliques no arquivo .zip para extrair o arquivo "SADOWSKY METROLINE HIFI.wav".

🎥 VIDEOAULA PASSO A PASSO NA TANK-B:
Assista aqui como importar o arquivo no aplicativo M-EFCS e regular a sua Tank-B:
👉 https://youtu.be/ZW-sc7VGR58

Qualquer dúvida que tiver para carregar ou timbrar, só me chamar aqui!"""

js = f"""
(() => {{
    const footer = document.querySelector("#main footer");
    if (!footer) return "Sem footer";
    const input = footer.querySelector("[contenteditable='true']");
    if (!input) return "Sem input";
    
    input.focus();
    // Simula digitacao limpa via execCommand
    document.execCommand("selectAll", false, null);
    document.execCommand("insertText", false, {repr(message)});
    
    // Dispara input event
    input.dispatchEvent(new Event("input", {{ bubbles: true }}));
    
    return {{ ok: true, textPreview: input.innerText.slice(0, 100) }};
}})()
"""

res = safari_dom.eval_script(url_contains="web.whatsapp.com", script=js)
print(res["result"]["data"])
