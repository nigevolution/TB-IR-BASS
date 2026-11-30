import sys
sys.path.insert(0, "/Users/elbsferreiranobre/Library/Application Support/com.nigevolution.computer-use-agent")
import safari_dom

js = """
(() => {
    // Busca todos os spans ou svgs na regiao inferior da tela da previa
    const elements = Array.from(document.querySelectorAll("span, div, button")).filter(el => {
        const rect = el.getBoundingClientRect();
        // Canto inferior direito (x > 800, y > 500)
        return rect.right > (window.innerWidth - 120) && rect.bottom > (window.innerHeight - 120) && rect.width > 20 && rect.height > 20;
    });
    return elements.map(el => ({
        tag: el.tagName,
        className: el.className,
        role: el.getAttribute("role"),
        rect: { x: el.getBoundingClientRect().x, y: el.getBoundingClientRect().y, w: el.getBoundingClientRect().width, h: el.getBoundingClientRect().height }
    }));
})()
"""
res = safari_dom.eval_script(url_contains="web.whatsapp.com", script=js)
print(res["result"]["data"])
