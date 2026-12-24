const LABELS = {
  "pt-br": {
    kicker: "Matriz objetiva por marca e modelo",
    title: "Compatibilidade por equipamento (WAV IR · AM4Data · NAM)",
    colModel: "Marca + Modelo",
    colWav: "WAV IR (imediato)",
    colAm4: "AM4Data (7 dias)",
    colNam: "NAM (7 dias)",
    colSw: "Software / Firmware",
    legend: [
      { cls: "is-yes", text: "Suporte confirmado" },
      { cls: "is-fw", text: "Depende de firmware / variante" },
      { cls: "is-conv", text: "Exige conversão no editor" },
      { cls: "is-no", text: "Não suportado / não listado" }
    ],
    footnote:
      "Arquivos efetivamente entregues neste pacote: WAV IR (.wav mono, 24-bit, 48 kHz — PCM/Extensible), AM4Data (.am4Data, assinatura AM4\\0, 7.868 bytes — formato proprietário M-VAVE) e NAM (.nam v0.7.0, 48 kHz, SlimmableContainer / WaveNet; Linear em Synth Bass). Matriz baseada em documentação oficial e notas de firmware consultadas em 23/12/2026; compatibilidade física de cada variante/firmware não foi testada em todos os aparelhos. Confirme a versão do firmware instalada antes de importar."
  },
  en: {
    kicker: "Objective matrix by brand and model",
    title: "Compatibility by hardware model (WAV IR · AM4Data · NAM)",
    colModel: "Brand + Model",
    colWav: "WAV IR (immediate)",
    colAm4: "AM4Data (7 days)",
    colNam: "NAM (7 days)",
    colSw: "Software / Firmware",
    legend: [
      { cls: "is-yes", text: "Confirmed support" },
      { cls: "is-fw", text: "Depends on firmware / variant" },
      { cls: "is-conv", text: "Requires editor conversion" },
      { cls: "is-no", text: "Not supported / not listed" }
    ],
    footnote:
      "Actual delivered files in this package: WAV IR (.wav mono, 24-bit, 48 kHz — PCM/Extensible), AM4Data (.am4Data, AM4\\0 header, 7,868 bytes — proprietary M-VAVE format), and NAM (.nam v0.7.0, 48 kHz, SlimmableContainer / WaveNet; Linear on Synth Bass). Matrix based on official manufacturer documentation and firmware notes checked on Dec 23, 2026; physical testing was not performed on every unit or firmware build. Confirm your installed firmware version before importing."
  },
  es: {
    kicker: "Matriz objetiva por marca y modelo",
    title: "Compatibilidad por equipo (WAV IR · AM4Data · NAM)",
    colModel: "Marca + Modelo",
    colWav: "WAV IR (inmediato)",
    colAm4: "AM4Data (7 días)",
    colNam: "NAM (7 días)",
    colSw: "Software / Firmware",
    legend: [
      { cls: "is-yes", text: "Soporte confirmado" },
      { cls: "is-fw", text: "Depende de firmware / variante" },
      { cls: "is-conv", text: "Requiere conversión en editor" },
      { cls: "is-no", text: "No soportado / no listado" }
    ],
    footnote:
      "Archivos realmente entregados en este paquete: WAV IR (.wav mono, 24-bit, 48 kHz — PCM/Extensible), AM4Data (.am4Data, cabecera AM4\\0, 7.868 bytes — formato propietario M-VAVE) y NAM (.nam v0.7.0, 48 kHz, SlimmableContainer / WaveNet; Linear en Synth Bass). Matriz basada en documentación oficial y notas de firmware consultadas el 23/12/2026; no se realizaron pruebas físicas en cada equipo o firmware. Confirma tu versión de firmware antes de importar."
  },
  "pt-pt": {
    kicker: "Matriz objetiva por marca e modelo",
    title: "Compatibilidade por equipamento (WAV IR · AM4Data · NAM)",
    colModel: "Marca + Modelo",
    colWav: "WAV IR (imediato)",
    colAm4: "AM4Data (7 dias)",
    colNam: "NAM (7 dias)",
    colSw: "Software / Firmware",
    legend: [
      { cls: "is-yes", text: "Suporte confirmado" },
      { cls: "is-fw", text: "Depende de firmware / variante" },
      { cls: "is-conv", text: "Exige conversão no editor" },
      { cls: "is-no", text: "Não suportado / não listado" }
    ],
    footnote:
      "Ficheiros efetivamente entregues neste pacote: WAV IR (.wav mono, 24-bit, 48 kHz — PCM/Extensible), AM4Data (.am4Data, cabeçalho AM4\\0, 7.868 bytes — formato proprietário M-VAVE) e NAM (.nam v0.7.0, 48 kHz, SlimmableContainer / WaveNet; Linear em Synth Bass). Matriz baseada em documentação oficial e notas de firmware consultadas em 23/12/2026; não foram efetuados testes físicos em todos os modelos/firmwares. Confirma a versão de firmware instalada antes de importar."
  }
};

// Rows: [brand, model, wav[cls,text], am4[cls,text], nam[cls,text], sw[locale]]
const M = (ptBr, en, es, ptPt) => ({ "pt-br": ptBr, en, es, "pt-pt": ptPt });
const NO_AM4 = ["is-no", M("Não (formato M-VAVE)", "No (M-VAVE format)", "No (formato M-VAVE)", "Não (formato M-VAVE)")];

export const COMPAT_MATRIX_ROWS = [
  {
    brand: "M-VAVE",
    model: "Tank-B / Tank-Bv2",
    wav: ["is-yes", M("Sim (IR Loader integrado)", "Yes (built-in IR Loader)", "Sí (IR Loader integrado)", "Sim (IR Loader integrado)")],
    am4: ["is-fw", M("Sim, com FW AM4 (ex.: V100 / M-UPGRADE-NTFS)", "Yes, with AM4 FW (e.g., V100 / M-UPGRADE-NTFS)", "Sí, con FW AM4 (ej.: V100 / M-UPGRADE-NTFS)", "Sim, com FW AM4 (ex.: V100 / M-UPGRADE-NTFS)")],
    nam: ["is-fw", M("Consulte FW: aba NAM A2 listada; variante v0.7.0 não testada", "Check FW: NAM A2 listed; v0.7.0 variant untested", "Consulta FW: NAM A2 listado; variante v0.7.0 no probada", "Consulta FW: NAM A2 listado; variante v0.7.0 não testada")],
    sw: M("M-EFCS (PC/Mobile) · M-UPGRADE / M-UPGRADE-NTFS · SINCO ANN V3.0.0 (conversão/treino)", "M-EFCS (PC/Mobile) · M-UPGRADE / M-UPGRADE-NTFS · SINCO ANN V3.0.0 (conversion/training)", "M-EFCS (PC/Móvil) · M-UPGRADE / M-UPGRADE-NTFS · SINCO ANN V3.0.0 (conversión/entrenamiento)", "M-EFCS (PC/Mobile) · M-UPGRADE / M-UPGRADE-NTFS · SINCO ANN V3.0.0 (conversão/treino)")
  },
  {
    brand: "M-VAVE",
    model: "MK-300",
    wav: ["is-yes", M("Sim (IR de terceiros via app/PC)", "Yes (third-party IR via app/PC)", "Sí (IR de terceros vía app/PC)", "Sim (IR de terceiros via app/PC)")],
    am4: ["is-fw", M("Sim, com FW AM4 (ex.: V076; V73 reseta GLOB)", "Yes, with AM4 FW (e.g., V076; V73 resets GLOB)", "Sí, con FW AM4 (ej.: V076; V73 reinicia GLOB)", "Sim, com FW AM4 (ex.: V076; V73 repõe GLOB)")],
    nam: ["is-fw", M("Consulte FW: NAM A2 citado; variante v0.7.0 não testada", "Check FW: NAM A2 listed; v0.7.0 variant untested", "Consulta FW: NAM A2 listado; variante v0.7.0 no probada", "Consulta FW: NAM A2 listado; variante v0.7.0 não testada")],
    sw: M("M-EFCS (PC/Mobile) · M-UPGRADE / M-UPGRADE-NTFS · SINCO ANN V3.0.0", "M-EFCS (PC/Mobile) · M-UPGRADE / M-UPGRADE-NTFS · SINCO ANN V3.0.0", "M-EFCS (PC/Móvil) · M-UPGRADE / M-UPGRADE-NTFS · SINCO ANN V3.0.0", "M-EFCS (PC/Mobile) · M-UPGRADE / M-UPGRADE-NTFS · SINCO ANN V3.0.0")
  },
  {
    brand: "M-VAVE",
    model: "MK-20 / MK-20 V2",
    wav: ["is-yes", M("Sim (24-bit / 48 kHz; IR customizado)", "Yes (24-bit / 48 kHz; custom IR)", "Sí (24-bit / 48 kHz; IR personalizado)", "Sim (24-bit / 48 kHz; IR personalizado)")],
    am4: ["is-fw", M("Sim, com FW AM4 (ex.: V089 / M-UPGRADE-NTFS)", "Yes, with AM4 FW (e.g., V089 / M-UPGRADE-NTFS)", "Sí, con FW AM4 (ej.: V089 / M-UPGRADE-NTFS)", "Sim, com FW AM4 (ex.: V089 / M-UPGRADE-NTFS)")],
    nam: ["is-fw", M("Consulte FW: NAM A2 citado; variante v0.7.0 não testada", "Check FW: NAM A2 listed; v0.7.0 variant untested", "Consulta FW: NAM A2 listado; variante v0.7.0 no probada", "Consulta FW: NAM A2 listado; variante v0.7.0 não testada")],
    sw: M("M-EFCS (PC; Mobile na aba NAM A2) · M-UPGRADE / M-UPGRADE-NTFS", "M-EFCS (PC; Mobile in NAM A2 tab) · M-UPGRADE / M-UPGRADE-NTFS", "M-EFCS (PC; Móvil en pestaña NAM A2) · M-UPGRADE / M-UPGRADE-NTFS", "M-EFCS (PC; Mobile no separador NAM A2) · M-UPGRADE / M-UPGRADE-NTFS")
  },
  {
    brand: "M-VAVE / Cuvave",
    model: "Cube Baby Bass",
    wav: ["is-conv", M("Sim (8 slots IR; pode exigir 44.1 kHz)", "Yes (8 IR slots; may require 44.1 kHz)", "Sí (8 slots IR; puede requerir 44.1 kHz)", "Sim (8 slots IR; pode exigir 44.1 kHz)")],
    am4: ["is-no", M("Não listado pela M-VAVE", "Not listed by M-VAVE", "No listado por M-VAVE", "Não listado pela M-VAVE")],
    nam: ["is-no", M("Não listado pela M-VAVE", "Not listed by M-VAVE", "No listado por M-VAVE", "Não listado pela M-VAVE")],
    sw: M("CubeSuite (legado USB) · M-VAVE indica Midi Suite", "CubeSuite (legacy USB) · M-VAVE suggests Midi Suite", "CubeSuite (legado USB) · M-VAVE indica Midi Suite", "CubeSuite (legado USB) · M-VAVE indica Midi Suite")
  },
  {
    brand: "Darkglass",
    model: "Anagram",
    wav: ["is-yes", M("Sim (.wav; motor 32-bit / 48 kHz)", "Yes (.wav; 32-bit / 48 kHz engine)", "Sí (.wav; motor 32-bit / 48 kHz)", "Sim (.wav; motor 32-bit / 48 kHz)")],
    am4: NO_AM4,
    nam: ["is-fw", M("Sim nativo A1/A2-Lite/A2-Full (KosmOS 1.17+/1.20+); v0.7.0 Slimmable não testado", "Native A1/A2-Lite/A2-Full (KosmOS 1.17+/1.20+); v0.7.0 Slimmable untested", "Nativo A1/A2-Lite/A2-Full (KosmOS 1.17+/1.20+); v0.7.0 Slimmable no probado", "Nativo A1/A2-Lite/A2-Full (KosmOS 1.17+/1.20+); v0.7.0 Slimmable não testado")],
    sw: M("Darkglass Suite · USB-C / TONE3000", "Darkglass Suite · USB-C / TONE3000", "Darkglass Suite · USB-C / TONE3000", "Darkglass Suite · USB-C / TONE3000")
  },
  {
    brand: "Dimehead",
    model: "NAM Player",
    wav: ["is-yes", M("Sim (.wav até 4096 amostras)", "Yes (.wav up to 4096 samples)", "Sí (.wav hasta 4096 muestras)", "Sim (.wav até 4096 amostras)")],
    am4: NO_AM4,
    nam: ["is-fw", M("Sim nativo A1/A2-Full/Lite/Nano; v0.7.0 Slimmable não testado", "Native A1/A2-Full/Lite/Nano; v0.7.0 Slimmable untested", "Nativo A1/A2-Full/Lite/Nano; v0.7.0 Slimmable no probado", "Nativo A1/A2-Full/Lite/Nano; v0.7.0 Slimmable não testado")],
    sw: M("Pen drive USB direto", "Direct USB flash drive", "Memoria USB directa", "Pen USB direta")
  },
  {
    brand: "HeadRush",
    model: "Prime / Core / Flex Prime",
    wav: ["is-yes", M("Sim (.wav; nativo 48 kHz)", "Yes (.wav; native 48 kHz)", "Sí (.wav; nativo 48 kHz)", "Sim (.wav; nativo 48 kHz)")],
    am4: NO_AM4,
    nam: ["is-fw", M("Sim nativo A1/A2 (FW 5.1+); v0.7.0 Slimmable não testado", "Native A1/A2 (FW 5.1+); v0.7.0 Slimmable untested", "Nativo A1/A2 (FW 5.1+); v0.7.0 Slimmable no probado", "Nativo A1/A2 (FW 5.1+); v0.7.0 Slimmable não testado")],
    sw: M("Modo USB / HeadRush Cloud (TONE3000)", "USB transfer / HeadRush Cloud (TONE3000)", "Modo USB / HeadRush Cloud (TONE3000)", "Modo USB / HeadRush Cloud (TONE3000)")
  },
  {
    brand: "MOD Audio",
    model: "MOD Dwarf",
    wav: ["is-yes", M("Sim (blocos IR .wav no plugin host)", "Yes (.wav IR blocks in plugin host)", "Sí (bloques IR .wav en host de plugins)", "Sim (blocos IR .wav no host de plugins)")],
    am4: NO_AM4,
    nam: ["is-fw", M("Foco em variantes leves/Nano (limite DSP); Full/v0.7.0 não testado", "Focused on lightweight/Nano (DSP limit); Full/v0.7.0 untested", "Enfocado en variantes ligeras/Nano (límite DSP); Full/v0.7.0 no probado", "Focado em variantes leves/Nano (limite DSP); Full/v0.7.0 não testado")],
    sw: M("Interface Web MOD", "MOD web interface", "Interfaz web MOD", "Interface web MOD")
  },
  {
    brand: "Two Notes",
    model: "OPUS",
    wav: ["is-yes", M("Sim (.wav/.aiff 16/24-bit, 44.1–96 kHz)", "Yes (.wav/.aiff 16/24-bit, 44.1–96 kHz)", "Sí (.wav/.aiff 16/24-bit, 44.1–96 kHz)", "Sim (.wav/.aiff 16/24-bit, 44.1–96 kHz)")],
    am4: NO_AM4,
    nam: ["is-no", M("Não confirmado / não nativo", "Not confirmed / not native", "No confirmado / no nativo", "Não confirmado / não nativo")],
    sw: M("Torpedo Remote", "Torpedo Remote", "Torpedo Remote", "Torpedo Remote")
  },
  {
    brand: "Hotone",
    model: "Ampero (1ª ger.)",
    wav: ["is-conv", M("Sim (converter p/ 44.1 kHz, 24-bit mono)", "Yes (convert to 44.1 kHz, 24-bit mono)", "Sí (convertir a 44.1 kHz, 24-bit mono)", "Sim (converter p/ 44.1 kHz, 24-bit mono)")],
    am4: NO_AM4,
    nam: ["is-no", M("Não confirmado para 1ª geração", "Not confirmed for 1st gen", "No confirmado para 1.ª generación", "Não confirmado para 1.ª geração")],
    sw: M("Ampero Editor", "Ampero Editor", "Ampero Editor", "Ampero Editor")
  },
  {
    brand: "Hotone",
    model: "Ampero II",
    wav: ["is-yes", M("Sim (.wav até 2048 pts; USB 44.1–192 kHz)", "Yes (.wav up to 2048 pts; USB 44.1–192 kHz)", "Sí (.wav hasta 2048 pts; USB 44.1–192 kHz)", "Sim (.wav até 2048 pts; USB 44.1–192 kHz)")],
    am4: NO_AM4,
    nam: ["is-fw", M("FW V1.4.0+: NAM A2 Lite (módulo próprio); v0.7.0 Slimmable não testado", "FW V1.4.0+: NAM A2 Lite (dedicated block); v0.7.0 Slimmable untested", "FW V1.4.0+: NAM A2 Lite (módulo propio); v0.7.0 Slimmable no probado", "FW V1.4.0+: NAM A2 Lite (módulo próprio); v0.7.0 Slimmable não testado")],
    sw: M("Ampero II Editor", "Ampero II Editor", "Ampero II Editor", "Ampero II Editor")
  },
  {
    brand: "Valeton",
    model: "GP-200",
    wav: ["is-conv", M("Sim (.wav; motor nativo 44.1 kHz)", "Yes (.wav; native 44.1 kHz engine)", "Sí (.wav; motor nativo 44.1 kHz)", "Sim (.wav; motor nativo 44.1 kHz)")],
    am4: NO_AM4,
    nam: ["is-conv", M("Não nativo: FW V1.7.4/V1.8.0+ converte p/ SnapTone no editor", "Not native: FW V1.7.4/V1.8.0+ converts to SnapTone in editor", "No nativo: FW V1.7.4/V1.8.0+ convierte a SnapTone en editor", "Não nativo: FW V1.7.4/V1.8.0+ converte p/ SnapTone no editor")],
    sw: M("GP-200 Setup / Editor", "GP-200 Setup / Editor", "GP-200 Setup / Editor", "GP-200 Setup / Editor")
  },
  {
    brand: "Sonicake",
    model: "Pocket Master",
    wav: ["is-fw", M("Sim (confirme taxa no firmware/app)", "Yes (verify sample rate in FW/app)", "Sí (confirma frecuencia en FW/app)", "Sim (confirma taxa no firmware/app)")],
    am4: NO_AM4,
    nam: ["is-conv", M("FW oficial v1.1.0+ converte .nam p/ Clone proprietário (não nativo)", "Stock FW v1.1.0+ converts .nam to proprietary Clone (not native)", "FW oficial v1.1.0+ convierte .nam a Clone propietario (no nativo)", "FW oficial v1.1.0+ converte .nam p/ Clone proprietário (não nativo)")],
    sw: M("Sonicake Manager / Soniclink", "Sonicake Manager / Soniclink", "Sonicake Manager / Soniclink", "Sonicake Manager / Soniclink")
  },
  {
    brand: "Mooer",
    model: "GE150",
    wav: ["is-conv", M("Sim (converter p/ 44.1 kHz, 24-bit, 512 pts)", "Yes (convert to 44.1 kHz, 24-bit, 512 pts)", "Sí (convertir a 44.1 kHz, 24-bit, 512 pts)", "Sim (converter p/ 44.1 kHz, 24-bit, 512 pts)")],
    am4: NO_AM4,
    nam: ["is-no", M("Não confirmado na doc oficial", "Not confirmed in official docs", "No confirmado en doc oficial", "Não confirmado na doc oficial")],
    sw: M("Editor Mooer GE150", "Mooer GE150 Editor", "Editor Mooer GE150", "Editor Mooer GE150")
  },
  {
    brand: "Mooer",
    model: "GE200",
    wav: ["is-conv", M("Sim (converter p/ 44.1 kHz, 24-bit, 512 pts)", "Yes (convert to 44.1 kHz, 24-bit, 512 pts)", "Sí (convertir a 44.1 kHz, 24-bit, 512 pts)", "Sim (converter p/ 44.1 kHz, 24-bit, 512 pts)")],
    am4: NO_AM4,
    nam: ["is-no", M("Não (.gnr/.gir são proprietários, não NAM)", "No (.gnr/.gir are proprietary, not NAM)", "No (.gnr/.gir son propietarios, no NAM)", "Não (.gnr/.gir são proprietários, não NAM)")],
    sw: M("Mooer GE Studio", "Mooer GE Studio", "Mooer GE Studio", "Mooer GE Studio")
  },
  {
    brand: "Mooer",
    model: "GE250",
    wav: ["is-conv", M("Sim (converter p/ 44.1 kHz, 24-bit, 2048 pts)", "Yes (convert to 44.1 kHz, 24-bit, 2048 pts)", "Sí (convertir a 44.1 kHz, 24-bit, 2048 pts)", "Sim (converter p/ 44.1 kHz, 24-bit, 2048 pts)")],
    am4: NO_AM4,
    nam: ["is-no", M("Não confirmado na doc oficial", "Not confirmed in official docs", "No confirmado en doc oficial", "Não confirmado na doc oficial")],
    sw: M("Mooer GE Studio", "Mooer GE Studio", "Mooer GE Studio", "Mooer GE Studio")
  },
  {
    brand: "Mooer",
    model: "GE300",
    wav: ["is-conv", M("Sim (converter p/ 44.1 kHz, 24-bit, 2048 pts)", "Yes (convert to 44.1 kHz, 24-bit, 2048 pts)", "Sí (convertir a 44.1 kHz, 24-bit, 2048 pts)", "Sim (converter p/ 44.1 kHz, 24-bit, 2048 pts)")],
    am4: NO_AM4,
    nam: ["is-no", M("Não confirmado na doc oficial", "Not confirmed in official docs", "No confirmado en doc oficial", "Não confirmado na doc oficial")],
    sw: M("Mooer GE Studio", "Mooer GE Studio", "Mooer GE Studio", "Mooer GE Studio")
  },
  {
    brand: "Line 6",
    model: "Helix / HX Stomp",
    wav: ["is-yes", M("Sim (HX Edit converte p/ 48 kHz, 16-bit mono, 1024/2048 pts)", "Yes (HX Edit converts to 48 kHz, 16-bit mono, 1024/2048 pts)", "Sí (HX Edit convierte a 48 kHz, 16-bit mono, 1024/2048 pts)", "Sim (HX Edit converte p/ 48 kHz, 16-bit mono, 1024/2048 pts)")],
    am4: NO_AM4,
    nam: ["is-no", M("Não suportado nativamente no FW oficial", "Not natively supported on official FW", "No soportado nativamente en FW oficial", "Não suportado nativamente no FW oficial")],
    sw: M("HX Edit", "HX Edit", "HX Edit", "HX Edit")
  },
  {
    brand: "Boss",
    model: "GT-1000 / GT-1000CORE",
    wav: ["is-yes", M("Sim (.wav; 16 slots usuário)", "Yes (.wav; 16 user slots)", "Sí (.wav; 16 slots usuario)", "Sim (.wav; 16 slots utilizador)")],
    am4: NO_AM4,
    nam: ["is-no", M("Não (doc oficial sem suporte .nam)", "No (no .nam in official docs)", "No (doc oficial sin soporte .nam)", "Não (doc oficial sem suporte .nam)")],
    sw: M("GT-1000 IR Loader / Tone Studio", "GT-1000 IR Loader / Tone Studio", "GT-1000 IR Loader / Tone Studio", "GT-1000 IR Loader / Tone Studio")
  },
  {
    brand: "Boss",
    model: "GX-100",
    wav: ["is-yes", M("Sim (.wav 44.1/48/96 kHz; 16 slots usuário)", "Yes (.wav 44.1/48/96 kHz; 16 user slots)", "Sí (.wav 44.1/48/96 kHz; 16 slots usuario)", "Sim (.wav 44.1/48/96 kHz; 16 slots utilizador)")],
    am4: NO_AM4,
    nam: ["is-no", M("Não (doc oficial sem suporte .nam)", "No (no .nam in official docs)", "No (doc oficial sin soporte .nam)", "Não (doc oficial sem suporte .nam)")],
    sw: M("BOSS Tone Studio", "BOSS Tone Studio", "BOSS Tone Studio", "BOSS Tone Studio")
  },
  {
    brand: "Zoom",
    model: "B6",
    wav: ["is-yes", M("Sim (.wav 44.1–192 kHz, 16/24/32-bit)", "Yes (.wav 44.1–192 kHz, 16/24/32-bit)", "Sí (.wav 44.1–192 kHz, 16/24/32-bit)", "Sim (.wav 44.1–192 kHz, 16/24/32-bit)")],
    am4: NO_AM4,
    nam: ["is-no", M("Não confirmado na doc oficial", "Not confirmed in official docs", "No confirmado en doc oficial", "Não confirmado na doc oficial")],
    sw: M("Zoom Handy Guitar Lab / SD", "Zoom Handy Guitar Lab / SD", "Zoom Handy Guitar Lab / SD", "Zoom Handy Guitar Lab / SD")
  },
  {
    brand: "DAW / Computador",
    model: "VST / AU / CLAP",
    wav: ["is-yes", M("Sim (qualquer plugin IR Loader)", "Yes (any IR Loader plugin)", "Sí (cualquier plugin IR Loader)", "Sim (qualquer plugin IR Loader)")],
    am4: NO_AM4,
    nam: ["is-yes", M("Sim (plugin oficial Neural Amp Modeler suporta SlimmableContainer)", "Yes (official Neural Amp Modeler plugin supports SlimmableContainer)", "Sí (plugin oficial Neural Amp Modeler soporta SlimmableContainer)", "Sim (plugin oficial Neural Amp Modeler suporta SlimmableContainer)")],
    sw: M("DAW + IR Loader / plugin Neural Amp Modeler", "DAW + IR Loader / Neural Amp Modeler plugin", "DAW + IR Loader / plugin Neural Amp Modeler", "DAW + IR Loader / plugin Neural Amp Modeler")
  }
];

function esc(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function renderCompatMatrixHtml(locale = "pt-br") {
  const L = LABELS[locale] || LABELS["pt-br"];
  const modelLabel = locale === "en" ? "DAW / Computer" : locale === "es" ? "DAW / Ordenador" : "DAW / Computador";
  const rowsHtml = COMPAT_MATRIX_ROWS.map((r) => {
    const brandText = r.brand === "DAW / Computador" ? modelLabel : r.brand;
    const [wc, wt] = r.wav;
    const [ac, at] = r.am4;
    const [nc, nt] = r.nam;
    return `        <tr>
          <th scope="row" data-label="${esc(L.colModel)}"><span class="tb-m-brand">${esc(brandText)}</span><strong class="tb-m-model">${esc(r.model)}</strong></th>
          <td data-label="${esc(L.colWav)}"><span class="tb-matrix-pill ${wc}">${esc(wt[locale])}</span></td>
          <td data-label="${esc(L.colAm4)}"><span class="tb-matrix-pill ${ac}">${esc(at[locale])}</span></td>
          <td data-label="${esc(L.colNam)}"><span class="tb-matrix-pill ${nc}">${esc(nt[locale])}</span></td>
          <td data-label="${esc(L.colSw)}" class="tb-m-sw">${esc(r.sw[locale])}</td>
        </tr>`;
  }).join("\n");

  const legendHtml = L.legend
    .map((it) => `<span class="tb-matrix-pill ${it.cls}">${esc(it.text)}</span>`)
    .join("");

  return `<details class="tb-compat-accordion tb-compat-matrix-accordion">
    <summary class="tb-compat-summary">
      <span class="tb-compat-matrix-heading">
        <span class="tb-compat-matrix-kicker">${esc(L.kicker)}</span>
        <span class="tb-compat-matrix-title">${esc(L.title)}</span>
      </span>
      <span class="tb-compat-chevron" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg></span>
    </summary>
    <div class="tb-compat-matrix-block">
    <div class="tb-compat-matrix-head">
      <div class="tb-matrix-legend">${legendHtml}</div>
    </div>
    <div class="tb-compat-matrix-wrap">
      <table class="tb-compat-matrix">
        <thead>
          <tr>
            <th scope="col">${esc(L.colModel)}</th>
            <th scope="col">${esc(L.colWav)}</th>
            <th scope="col">${esc(L.colAm4)}</th>
            <th scope="col">${esc(L.colNam)}</th>
            <th scope="col">${esc(L.colSw)}</th>
          </tr>
        </thead>
        <tbody>
${rowsHtml}
        </tbody>
      </table>
    </div>
    <p class="tb-matrix-footnote">${esc(L.footnote)}</p>
    </div>
  </details>`;
}
