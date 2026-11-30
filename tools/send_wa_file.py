import sys
sys.path.insert(0, "/Users/elbsferreiranobre/Library/Application Support/com.nigevolution.computer-use-agent")
import safari_dom, time

js = """
(() => {
    // Busca o botao de enviar da pre-visualizacao de documento
    const sendBtn = document.querySelector("span[data-icon='send']") || 
                    document.querySelector("div[role='button'][aria-label='Enviar']") ||
                    document.querySelector("button[aria-label='Enviar']");
    if (sendBtn) {
        let el = sendBtn;
        while (el && el.tagName !== "BUTTON" && el.getAttribute("role") !== "button" && el.parentElement) {
            el = el.parentElement;
        }
        el.click();
        return "Clicou no botao Enviar";
    }
    return "Botao Enviar nao encontrado";
})()
"""
res = safari_dom.eval_script(url_contains="web.whatsapp.com", script=js)
print(res["result"]["data"])
