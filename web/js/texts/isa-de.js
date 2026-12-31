// Befehlsliste, Deutsch. Per mnemonic of web/js/isa-data.js:
//   text     one or two sentences (Markdown subset of markup.js)
//   line     short meaning of one concrete instruction in the debugger; {0}, {1}, {2} are its
//            operands, {target} is a jump target (label, address or "der Adresse in r1")
//   example  two lines that assemble as they stand
// Cycles and flags never appear here: the page takes them from the data.
export default {
  mov: {
    text: 'Kopiert einen Wert in ein Register: aus einem anderen Register oder als Zahl aus dem Befehl. Für größere Zahlen nimmst du `li`; der Assembler macht daraus `mov` und `movhi`.',
    line: '{0} = {1}',
    example: ['mov r1, 42  ; r1 = 42', 'mov r2, r1  ; r2 = 42'],
  },
  movhi: {
    text: 'Setzt die oberen 16 Bit eines Registers, die unteren 16 Bit bleiben. Mit `mov` davor entsteht so jede 32-Bit-Zahl. Genau das macht `li`.',
    line: 'obere 16 Bit von {0} = {1}, untere bleiben',
    example: ['mov r1, 16   ; r1 = 16', 'movhi r1, 1  ; r1 = 65552'],
  },
  lea: {
    text: 'Berechnet die Adresse eines Speicheroperanden, ohne auf den Speicher zuzugreifen. Praktisch für Zeiger auf lokale Variablen.',
    line: '{0} = Adresse {1}, ohne Speicherzugriff',
    example: ['mov r1, 100       ; r1 = 100', 'lea r2, [r1 + 8]  ; r2 = 108'],
  },
  add: {
    text: 'Addiert zwei Werte. Passt die Summe nicht in 32 Bit, fällt der Übertrag weg: Gerechnet wird modulo 2³².',
    line: '{0} = {1} + {2}',
    example: ['mov r1, 5      ; r1 = 5', 'add r2, r1, 3  ; r2 = 8'],
  },
  sub: {
    text: 'Zieht den zweiten Wert vom ersten ab, ebenfalls modulo 2³².',
    line: '{0} = {1} − {2}',
    example: ['mov r1, 5      ; r1 = 5', 'sub r2, r1, 8  ; r2 = -3'],
  },
  mul: {
    text: 'Multipliziert zwei Werte und behält die unteren 32 Bit des Produkts.',
    line: '{0} = {1} × {2}',
    example: ['mov r1, 6      ; r1 = 6', 'mul r2, r1, 7  ; r2 = 42'],
  },
  div: {
    text: 'Dividiert mit Vorzeichen und rundet zur 0 hin: −7 durch 2 ergibt −3. Eine Division durch 0 stoppt das Programm mit einem Fehler.',
    line: '{0} = {1} / {2}, mit Vorzeichen',
    example: ['mov r1, -7     ; r1 = -7', 'div r2, r1, 2  ; r2 = -3'],
  },
  divu: {
    text: 'Dividiert ohne Vorzeichen: Beide Werte zählen als 0 bis 4294967295. Eine Division durch 0 stoppt das Programm mit einem Fehler.',
    line: '{0} = {1} / {2}, ohne Vorzeichen',
    example: ['mov r1, -1      ; 4294967295', 'divu r2, r1, 2  ; r2 = 2147483647'],
  },
  rem: {
    text: 'Rest der Division mit Vorzeichen. Der Rest hat das Vorzeichen des ersten Werts: Bei −7 durch 2 bleibt −1. Eine Division durch 0 stoppt das Programm mit einem Fehler.',
    line: '{0} = Rest von {1} / {2}, mit Vorzeichen',
    example: ['mov r1, -7     ; r1 = -7', 'rem r2, r1, 2  ; r2 = -1'],
  },
  remu: {
    text: 'Rest der Division ohne Vorzeichen. Mit dem Rest durch n bleibt eine Zahl im Bereich 0 bis n − 1. Eine Division durch 0 stoppt das Programm mit einem Fehler.',
    line: '{0} = Rest von {1} / {2}, ohne Vorzeichen',
    example: ['mov r1, 17      ; r1 = 17', 'remu r2, r1, 5  ; r2 = 2'],
  },
  neg: {
    text: 'Dreht das Vorzeichen um: 0 minus den Wert. Nur −2147483648 bleibt gleich, weil 2147483648 nicht in 32 Bit mit Vorzeichen passt.',
    line: '{0} = −{1}',
    example: ['mov r1, 5   ; r1 = 5', 'neg r2, r1  ; r2 = -5'],
  },
  and: {
    text: 'Verknüpft Bit für Bit: Ein Bit wird nur 1, wenn es in beiden Werten 1 ist. Mit einer Maske blendest du so Bits aus.',
    line: '{0} = {1} & {2}, Bit für Bit und',
    example: ['mov r1, 0b1101      ; r1 = 13', 'and r2, r1, 0b0110  ; r2 = 4'],
  },
  or: {
    text: 'Verknüpft Bit für Bit: Ein Bit wird 1, wenn es in mindestens einem der beiden Werte 1 ist. So setzt du einzelne Bits.',
    line: '{0} = {1} | {2}, Bit für Bit oder',
    example: ['mov r1, 0b1000     ; r1 = 8', 'or r2, r1, 0b0011  ; r2 = 11'],
  },
  xor: {
    text: 'Verknüpft Bit für Bit: Ein Bit wird 1, wenn es in genau einem der beiden Werte 1 ist. So kippst du einzelne Bits.',
    line: '{0} = {1} ^ {2}, Bit für Bit entweder oder',
    example: ['mov r1, 0b1100      ; r1 = 12', 'xor r2, r1, 0b1010  ; r2 = 6'],
  },
  not: {
    text: 'Kippt alle 32 Bits: Aus 0 wird 1 und aus 1 wird 0.',
    line: '{0} = {1} mit gekippten Bits',
    example: ['mov r1, 0   ; r1 = 0', 'not r2, r1  ; r2 = -1'],
  },
  shl: {
    text: 'Schiebt alle Bits nach links, rechts kommen Nullen nach. Um n Bits heißt: mal 2ⁿ (modulo 2³²). Steht die Weite in einem Register, zählen nur seine untersten 5 Bits.',
    line: '{0} = {1} um {2} Bits nach links geschoben',
    example: ['mov r1, 3      ; r1 = 3', 'shl r2, r1, 4  ; r2 = 48'],
  },
  shr: {
    text: 'Schiebt alle Bits nach rechts, links kommen Nullen nach. Um n Bits heißt: ohne Vorzeichen durch 2ⁿ, abgerundet. Für negative Zahlen nimmst du `sar`.',
    line: '{0} = {1} um {2} Bits nach rechts, links Nullen',
    example: ['mov r1, 40     ; r1 = 40', 'shr r2, r1, 3  ; r2 = 5'],
  },
  sar: {
    text: 'Schiebt alle Bits nach rechts, links kommt das Vorzeichenbit nach. Eine negative Zahl bleibt so negativ; abgerundet wird nach unten: −7 um 1 Bit ergibt −4.',
    line: '{0} = {1} um {2} Bits nach rechts, Vorzeichen bleibt',
    example: ['mov r1, -7     ; r1 = -7', 'sar r2, r1, 1  ; r2 = -4'],
  },
  cmp: {
    text: 'Vergleicht a mit b: rechnet a − b, ohne ein Register zu ändern. Ein bedingter Sprung danach wertet den Vergleich aus.',
    line: 'vergleicht {0} mit {1}, kein Register ändert sich',
    example: ['oben:  cmp r1, 10  ; r1 mit 10 vergleichen', '       jgt oben    ; wenn r1 > 10'],
  },
  tst: {
    text: 'Prüft Bits: rechnet a & b, ohne ein Register zu ändern. Ein `jz` danach springt, wenn alle geprüften Bits 0 sind.',
    line: 'prüft die Bits {0} & {1}, kein Register ändert sich',
    example: ['oben:  tst r1, 1  ; unterstes Bit prüfen', '       jnz oben   ; wenn r1 ungerade ist'],
  },
  jmp: {
    text: 'Springt immer: Weiter geht es beim Label oder bei der Adresse im Register.',
    line: 'springt zu {target}',
    example: ['oben:  add r1, 1', '       jmp oben   ; Endlosschleife'],
  },
  jz: {
    text: 'Springt nach `cmp a, b`, wenn a = b ist. Nach einem Rechenbefehl heißt das: wenn das Ergebnis 0 war.',
    line: 'springt zu {target}, wenn a = b (Ergebnis 0)',
    example: ['oben:  cmp r1, r2', '       jz oben     ; wenn r1 = r2'],
  },
  jnz: {
    text: 'Springt nach `cmp a, b`, wenn a ≠ b ist. Nach einem Rechenbefehl heißt das: wenn das Ergebnis nicht 0 war.',
    line: 'springt zu {target}, wenn a ≠ b (Ergebnis nicht 0)',
    example: ['oben:  sub r1, 1', '       jnz oben   ; bis r1 = 0'],
  },
  jlt: {
    text: 'Springt nach `cmp a, b`, wenn a < b ist, mit Vorzeichen: −1 ist kleiner als 1. Ohne Vorzeichen nimmst du `jb`.',
    line: 'springt zu {target}, wenn a < b (mit Vorzeichen)',
    example: ['oben:  cmp r1, r2', '       jlt oben    ; wenn r1 < r2'],
  },
  jge: {
    text: 'Springt nach `cmp a, b`, wenn a ≥ b ist, mit Vorzeichen: 1 ist größer als −1. Ohne Vorzeichen nimmst du `jae`.',
    line: 'springt zu {target}, wenn a ≥ b (mit Vorzeichen)',
    example: ['oben:  cmp r1, r2', '       jge oben    ; wenn r1 ≥ r2'],
  },
  jle: {
    text: 'Springt nach `cmp a, b`, wenn a ≤ b ist, mit Vorzeichen: −1 ist kleiner als 1. Ohne Vorzeichen nimmst du `jbe`.',
    line: 'springt zu {target}, wenn a ≤ b (mit Vorzeichen)',
    example: ['oben:  cmp r1, r2', '       jle oben    ; wenn r1 ≤ r2'],
  },
  jgt: {
    text: 'Springt nach `cmp a, b`, wenn a > b ist, mit Vorzeichen: 1 ist größer als −1. Ohne Vorzeichen nimmst du `ja`.',
    line: 'springt zu {target}, wenn a > b (mit Vorzeichen)',
    example: ['oben:  cmp r1, r2', '       jgt oben    ; wenn r1 > r2'],
  },
  jb: {
    text: 'Springt nach `cmp a, b`, wenn a < b ist, ohne Vorzeichen: −1 zählt als 4294967295 und ist größer als 1. Mit Vorzeichen nimmst du `jlt`.',
    line: 'springt zu {target}, wenn a < b (ohne Vorzeichen)',
    example: ['oben:  cmp r1, r2', '       jb oben     ; wenn r1 < r2'],
  },
  jae: {
    text: 'Springt nach `cmp a, b`, wenn a ≥ b ist, ohne Vorzeichen: −1 zählt als 4294967295. So prüft ein einziger Vergleich mit der Grenze auch auf negative Werte. Mit Vorzeichen nimmst du `jge`.',
    line: 'springt zu {target}, wenn a ≥ b (ohne Vorzeichen)',
    example: ['oben:  cmp r1, 64', '       jae oben    ; r1 nicht in 0 bis 63'],
  },
  jbe: {
    text: 'Springt nach `cmp a, b`, wenn a ≤ b ist, ohne Vorzeichen: −1 zählt als 4294967295 und ist größer als 1. Mit Vorzeichen nimmst du `jle`.',
    line: 'springt zu {target}, wenn a ≤ b (ohne Vorzeichen)',
    example: ['oben:  cmp r1, r2', '       jbe oben    ; wenn r1 ≤ r2'],
  },
  ja: {
    text: 'Springt nach `cmp a, b`, wenn a > b ist, ohne Vorzeichen: −1 zählt als 4294967295 und ist größer als 1. Mit Vorzeichen nimmst du `jgt`.',
    line: 'springt zu {target}, wenn a > b (ohne Vorzeichen)',
    example: ['oben:  cmp r1, r2', '       ja oben     ; wenn r1 > r2'],
  },
  js: {
    text: 'Springt, wenn das letzte Rechenergebnis negativ war. Nach `cmp a, b` ist das a − b; läuft diese Rechnung über, stimmt das Vorzeichen nicht mehr. Für a < b nimmst du deshalb `jlt`.',
    line: 'springt zu {target}, wenn das letzte Ergebnis < 0 war',
    example: ['oben:  add r1, 1', '       js oben    ; solange r1 < 0'],
  },
  jns: {
    text: 'Springt, wenn das letzte Rechenergebnis nicht negativ war, also 0 oder größer. Nach `cmp a, b` ist das a − b; läuft diese Rechnung über, stimmt das Vorzeichen nicht mehr. Für a ≥ b nimmst du deshalb `jge`.',
    line: 'springt zu {target}, wenn das letzte Ergebnis ≥ 0 war',
    example: ['oben:  sub r1, 1', '       jns oben   ; bis r1 negativ ist'],
  },
  jo: {
    text: 'Springt, wenn die letzte Rechnung mit Vorzeichen übergelaufen ist. Nach `cmp a, b` heißt das: a − b passt nicht in −2147483648 bis 2147483647.',
    line: 'springt zu {target}, wenn zuletzt etwas überlief',
    example: ['oben:  add r1, r2', '       jo oben     ; wenn r1 + r2 überlief'],
  },
  jno: {
    text: 'Springt, wenn die letzte Rechnung mit Vorzeichen nicht übergelaufen ist. Nach `cmp a, b` heißt das: a − b passt in −2147483648 bis 2147483647.',
    line: 'springt zu {target}, wenn zuletzt nichts überlief',
    example: ['oben:  add r1, r2', '       jno oben    ; bis r1 + r2 überläuft'],
  },
  ld: {
    text: 'Lädt ein Wort (4 Bytes) aus dem Speicher in ein Register. Die Adresse muss ein Vielfaches von 4 sein.',
    line: '{0} = Wort im Speicher bei {1}',
    example: ['mov r1, INPUT    ; Adresse der Eingabe', 'ld r2, [r1 + 4]  ; zweites Wort'],
  },
  ldb: {
    text: 'Lädt ein Byte aus dem Speicher und setzt die oberen 24 Bit auf 0. Das Ergebnis liegt zwischen 0 und 255.',
    line: '{0} = Byte im Speicher bei {1}, 0 bis 255',
    example: ['mov r1, INPUT     ; Adresse der Eingabe', 'ldb r2, [r1 + 1]  ; zweites Byte'],
  },
  ldbs: {
    text: 'Lädt ein Byte aus dem Speicher mit Vorzeichen. Das Ergebnis liegt zwischen −128 und 127.',
    line: '{0} = Byte im Speicher bei {1}, −128 bis 127',
    example: ['mov r1, INPUT  ; Adresse der Eingabe', 'ldbs r2, [r1]  ; erstes Byte'],
  },
  st: {
    text: 'Speichert ein Register als Wort (4 Bytes). Links steht das Register, rechts das Ziel im Speicher. Die Adresse muss ein Vielfaches von 4 sein.',
    line: 'speichert {0} als Wort bei {1}',
    example: ['mov r1, 7       ; r1 = 7', 'st r1, [INPUT]  ; 7 in den Speicher'],
  },
  stb: {
    text: 'Speichert das unterste Byte eines Registers. So setzt du auch ein Pixel auf dem Bildschirm.',
    line: 'speichert das unterste Byte von {0} bei {1}',
    example: ['mov r1, RED       ; r1 = 4', 'stb r1, [SCREEN]  ; Pixel links oben'],
  },
  push: {
    text: 'Legt ein Register auf den Stack: `sp` sinkt um 4, dort steht dann der Wert.',
    line: 'legt {0} auf den Stack',
    example: ['push r4  ; r4 sichern', 'pop r4   ; und zurückholen'],
  },
  pop: {
    text: 'Holt den obersten Wert vom Stack in ein Register. `sp` steigt um 4.',
    line: 'holt den obersten Wert vom Stack nach {0}',
    example: ['push r1  ; r1 auf den Stack', 'pop r2   ; r2 hat den Wert von r1'],
  },
  call: {
    text: 'Ruft ein Unterprogramm auf: legt die Adresse des nächsten Befehls auf den Stack und springt zum Label oder zur Adresse im Register. `ret` führt zurück.',
    line: 'ruft das Unterprogramm bei {target} auf',
    example: ['       call kurz  ; ruft kurz auf', 'kurz:  halt       ; hier geht es weiter'],
  },
  ret: {
    text: 'Beendet ein Unterprogramm: holt die Rücksprungadresse vom Stack und springt dorthin. Vorher muss alles wieder herunter, was das Unterprogramm auf den Stack gelegt hat.',
    line: 'holt die Rücksprungadresse vom Stack und springt dorthin',
    example: ['mehr:  add r0, 1  ; im Unterprogramm', '       ret        ; zurück zum Aufrufer'],
  },
  sys: {
    text: 'Ruft einen [Systemaufruf](handbuch:systemaufrufe) der Maschine: Eingabe, Ausgabe, Heap oder Zufallszahlen. Ein Ergebnis steht in `r0`, andere Register ändern sich nicht.',
    line: 'Systemaufruf {0}, Ergebnis in r0',
    example: ['mov r0, 42     ; r0 = 42', 'sys WRITE_INT  ; gibt 42 aus'],
  },
  nop: {
    text: 'Tut nichts. Die Maschine geht einfach zum nächsten Befehl weiter.',
    line: 'tut nichts',
    example: ['nop   ; nichts', 'halt  ; Ende'],
  },
  halt: {
    text: 'Beendet das Programm. Fehlt `halt` am Ende, läuft die Maschine über den Code hinaus und meldet einen Fehler.',
    line: 'beendet das Programm',
    example: ['mov r0, 1  ; r0 = 1', 'halt       ; Ende'],
  },
};
