import sys
sys.path.insert(0, "/Users/elbsferreiranobre/Library/Application Support/com.nigevolution.computer-use-agent")
import safari_dom, time

time.sleep(2)
js = """
(() => {
    const main = document.querySelector("#main");
    if (!main) return "Sem #main";
    const messages = Array.from(main.querySelectorAll("div.message-out, div[data-id]")).map(m => m.innerText);
    const lastMessage = messages[messages.length - 1] || "";
    return {
        totalOut: messages.length,
        lastMessageSnippet: lastMessage.slice(0, 300)
    };
})()
"""
res = safari_dom.eval_script(url_contains="web.whatsapp.com", script=js)
print(res["result"]["data"])
