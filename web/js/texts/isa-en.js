// Instruction list, English. Same shape as isa-de.js: `text`, `line` and `example` per mnemonic.
export default {
  mov: {
    text: 'Copies a value into a register: from another register or as a number from the instruction. For larger numbers use `li`; the assembler turns it into `mov` and `movhi`.',
    line: '{0} = {1}',
    example: ['mov r1, 42  ; r1 = 42', 'mov r2, r1  ; r2 = 42'],
  },
  movhi: {
    text: 'Sets the upper 16 bits of a register, the lower 16 bits stay. With a `mov` before it, this builds any 32-bit number. That is exactly what `li` does.',
    line: 'upper 16 bits of {0} = {1}, the lower ones stay',
    example: ['mov r1, 16   ; r1 = 16', 'movhi r1, 1  ; r1 = 65552'],
  },
  lea: {
    text: 'Computes the address of a memory operand without accessing memory. Handy for pointers to local variables.',
    line: '{0} = address {1}, no memory access',
    example: ['mov r1, 100       ; r1 = 100', 'lea r2, [r1 + 8]  ; r2 = 108'],
  },
  add: {
    text: 'Adds two values. If the sum does not fit into 32 bits, the carry is dropped: the result is modulo 2³².',
    line: '{0} = {1} + {2}',
    example: ['mov r1, 5      ; r1 = 5', 'add r2, r1, 3  ; r2 = 8'],
  },
  sub: {
    text: 'Subtracts the second value from the first, also modulo 2³².',
    line: '{0} = {1} − {2}',
    example: ['mov r1, 5      ; r1 = 5', 'sub r2, r1, 8  ; r2 = -3'],
  },
  mul: {
    text: 'Multiplies two values and keeps the lower 32 bits of the product.',
    line: '{0} = {1} × {2}',
    example: ['mov r1, 6      ; r1 = 6', 'mul r2, r1, 7  ; r2 = 42'],
  },
  div: {
    text: 'Divides signed and rounds towards 0: −7 divided by 2 is −3. A division by 0 stops the program with an error.',
    line: '{0} = {1} / {2}, signed',
    example: ['mov r1, -7     ; r1 = -7', 'div r2, r1, 2  ; r2 = -3'],
  },
  divu: {
    text: 'Divides unsigned: both values count as 0 to 4294967295. A division by 0 stops the program with an error.',
    line: '{0} = {1} / {2}, unsigned',
    example: ['mov r1, -1      ; 4294967295', 'divu r2, r1, 2  ; r2 = 2147483647'],
  },
  rem: {
    text: 'Remainder of the signed division. It has the sign of the first value: −7 divided by 2 leaves −1. A division by 0 stops the program with an error.',
    line: '{0} = remainder of {1} / {2}, signed',
    example: ['mov r1, -7     ; r1 = -7', 'rem r2, r1, 2  ; r2 = -1'],
  },
  remu: {
    text: 'Remainder of the unsigned division. The remainder by n keeps a number in the range 0 to n − 1. A division by 0 stops the program with an error.',
    line: '{0} = remainder of {1} / {2}, unsigned',
    example: ['mov r1, 17      ; r1 = 17', 'remu r2, r1, 5  ; r2 = 2'],
  },
  neg: {
    text: 'Flips the sign: 0 minus the value. Only −2147483648 stays the same, because 2147483648 does not fit into 32 bits signed.',
    line: '{0} = −{1}',
    example: ['mov r1, 5   ; r1 = 5', 'neg r2, r1  ; r2 = -5'],
  },
  and: {
    text: 'Combines bit by bit: a bit becomes 1 only if it is 1 in both values. With a mask you clear the bits you do not want.',
    line: '{0} = {1} & {2}, bitwise and',
    example: ['mov r1, 0b1101      ; r1 = 13', 'and r2, r1, 0b0110  ; r2 = 4'],
  },
  or: {
    text: 'Combines bit by bit: a bit becomes 1 if it is 1 in at least one of the two values. This sets single bits.',
    line: '{0} = {1} | {2}, bitwise or',
    example: ['mov r1, 0b1000     ; r1 = 8', 'or r2, r1, 0b0011  ; r2 = 11'],
  },
  xor: {
    text: 'Combines bit by bit: a bit becomes 1 if it is 1 in exactly one of the two values. This flips single bits.',
    line: '{0} = {1} ^ {2}, bitwise exclusive or',
    example: ['mov r1, 0b1100      ; r1 = 12', 'xor r2, r1, 0b1010  ; r2 = 6'],
  },
  not: {
    text: 'Flips all 32 bits: 0 becomes 1 and 1 becomes 0.',
    line: '{0} = {1} with all bits flipped',
    example: ['mov r1, 0   ; r1 = 0', 'not r2, r1  ; r2 = -1'],
  },
  shl: {
    text: 'Shifts all bits to the left, zeros come in on the right. By n bits means: times 2ⁿ (modulo 2³²). If the width is in a register, only its lowest 5 bits count.',
    line: '{0} = {1} shifted left by {2} bits',
    example: ['mov r1, 3      ; r1 = 3', 'shl r2, r1, 4  ; r2 = 48'],
  },
  shr: {
    text: 'Shifts all bits to the right, zeros come in on the left. By n bits means: unsigned division by 2ⁿ, rounded down. For negative numbers use `sar`.',
    line: '{0} = {1} shifted right by {2} bits, zeros from the left',
    example: ['mov r1, 40     ; r1 = 40', 'shr r2, r1, 3  ; r2 = 5'],
  },
  sar: {
    text: 'Shifts all bits to the right, copies of the sign bit come in on the left. So a negative number stays negative; it rounds down: −7 by 1 bit is −4.',
    line: '{0} = {1} shifted right by {2} bits, the sign stays',
    example: ['mov r1, -7     ; r1 = -7', 'sar r2, r1, 1  ; r2 = -4'],
  },
  cmp: {
    text: 'Compares a with b: computes a − b without changing a register. A conditional jump after it uses the comparison.',
    line: 'compares {0} with {1}, no register changes',
    example: ['top:   cmp r1, 10  ; compare r1 with 10', '       jgt top     ; if r1 > 10'],
  },
  tst: {
    text: 'Tests bits: computes a & b without changing a register. A `jz` after it jumps if all tested bits are 0.',
    line: 'tests the bits {0} & {1}, no register changes',
    example: ['top:   tst r1, 1  ; test the lowest bit', '       jnz top    ; if r1 is odd'],
  },
  jmp: {
    text: 'Always jumps: execution goes on at the label or at the address in the register.',
    line: 'jumps to {target}',
    example: ['top:   add r1, 1', '       jmp top    ; endless loop'],
  },
  jz: {
    text: 'Jumps after `cmp a, b` if a = b. After arithmetic it means: if the result was 0.',
    line: 'jumps to {target} if a = b (result 0)',
    example: ['top:   cmp r1, r2', '       jz top      ; if r1 = r2'],
  },
  jnz: {
    text: 'Jumps after `cmp a, b` if a ≠ b. After arithmetic it means: if the result was not 0.',
    line: 'jumps to {target} if a ≠ b (result not 0)',
    example: ['top:   sub r1, 1', '       jnz top    ; until r1 = 0'],
  },
  jlt: {
    text: 'Jumps after `cmp a, b` if a < b, signed: −1 is less than 1. For unsigned numbers use `jb`.',
    line: 'jumps to {target} if a < b (signed)',
    example: ['top:   cmp r1, r2', '       jlt top     ; if r1 < r2'],
  },
  jge: {
    text: 'Jumps after `cmp a, b` if a ≥ b, signed: 1 is greater than −1. For unsigned numbers use `jae`.',
    line: 'jumps to {target} if a ≥ b (signed)',
    example: ['top:   cmp r1, r2', '       jge top     ; if r1 ≥ r2'],
  },
  jle: {
    text: 'Jumps after `cmp a, b` if a ≤ b, signed: −1 is less than 1. For unsigned numbers use `jbe`.',
    line: 'jumps to {target} if a ≤ b (signed)',
    example: ['top:   cmp r1, r2', '       jle top     ; if r1 ≤ r2'],
  },
  jgt: {
    text: 'Jumps after `cmp a, b` if a > b, signed: 1 is greater than −1. For unsigned numbers use `ja`.',
    line: 'jumps to {target} if a > b (signed)',
    example: ['top:   cmp r1, r2', '       jgt top     ; if r1 > r2'],
  },
  jb: {
    text: 'Jumps after `cmp a, b` if a < b, unsigned: −1 counts as 4294967295 and is greater than 1. For signed numbers use `jlt`.',
    line: 'jumps to {target} if a < b (unsigned)',
    example: ['top:   cmp r1, r2', '       jb top      ; if r1 < r2'],
  },
  jae: {
    text: 'Jumps after `cmp a, b` if a ≥ b, unsigned: −1 counts as 4294967295. So a single comparison with the limit also catches negative values. For signed numbers use `jge`.',
    line: 'jumps to {target} if a ≥ b (unsigned)',
    example: ['top:   cmp r1, 64', '       jae top     ; r1 not in 0 to 63'],
  },
  jbe: {
    text: 'Jumps after `cmp a, b` if a ≤ b, unsigned: −1 counts as 4294967295 and is greater than 1. For signed numbers use `jle`.',
    line: 'jumps to {target} if a ≤ b (unsigned)',
    example: ['top:   cmp r1, r2', '       jbe top     ; if r1 ≤ r2'],
  },
  ja: {
    text: 'Jumps after `cmp a, b` if a > b, unsigned: −1 counts as 4294967295 and is greater than 1. For signed numbers use `jgt`.',
    line: 'jumps to {target} if a > b (unsigned)',
    example: ['top:   cmp r1, r2', '       ja top      ; if r1 > r2'],
  },
  js: {
    text: 'Jumps if the last arithmetic result was negative. After `cmp a, b` that is a − b; if this subtraction overflows, its sign is wrong. That is why you use `jlt` for a < b.',
    line: 'jumps to {target} if the last result was negative',
    example: ['top:   add r1, 1', '       js top     ; while r1 < 0'],
  },
  jns: {
    text: 'Jumps if the last arithmetic result was not negative, that is 0 or greater. After `cmp a, b` that is a − b; if this subtraction overflows, its sign is wrong. That is why you use `jge` for a ≥ b.',
    line: 'jumps to {target} if the last result was not negative',
    example: ['top:   sub r1, 1', '       jns top    ; until r1 is negative'],
  },
  jo: {
    text: 'Jumps if the last arithmetic overflowed as signed numbers. After `cmp a, b` it means: a − b does not fit into −2147483648 to 2147483647.',
    line: 'jumps to {target} if the last arithmetic overflowed',
    example: ['top:   add r1, r2', '       jo top      ; if r1 + r2 overflowed'],
  },
  jno: {
    text: 'Jumps if the last arithmetic did not overflow as signed numbers. After `cmp a, b` it means: a − b fits into −2147483648 to 2147483647.',
    line: 'jumps to {target} if the last arithmetic did not overflow',
    example: ['top:   add r1, r2', '       jno top     ; until r1 + r2 overflows'],
  },
  ld: {
    text: 'Loads a word (4 bytes) from memory into a register. The address must be a multiple of 4.',
    line: '{0} = word in memory at {1}',
    example: ['mov r1, INPUT    ; address of the input', 'ld r2, [r1 + 4]  ; second word'],
  },
  ldb: {
    text: 'Loads a byte from memory and sets the upper 24 bits to 0. The result is between 0 and 255.',
    line: '{0} = byte in memory at {1}, 0 to 255',
    example: ['mov r1, INPUT     ; address of the input', 'ldb r2, [r1 + 1]  ; second byte'],
  },
  ldbs: {
    text: 'Loads a byte from memory as a signed number. The result is between −128 and 127.',
    line: '{0} = byte in memory at {1}, −128 to 127',
    example: ['mov r1, INPUT  ; address of the input', 'ldbs r2, [r1]  ; first byte'],
  },
  st: {
    text: 'Stores a register as a word (4 bytes). The register is on the left, the target in memory on the right. The address must be a multiple of 4.',
    line: 'stores {0} as a word at {1}',
    example: ['mov r1, 7       ; r1 = 7', 'st r1, [INPUT]  ; 7 into memory'],
  },
  stb: {
    text: 'Stores the lowest byte of a register. This is also how you set a pixel on the screen.',
    line: 'stores the lowest byte of {0} at {1}',
    example: ['mov r1, RED       ; r1 = 4', 'stb r1, [SCREEN]  ; top left pixel'],
  },
  push: {
    text: 'Puts a register on the stack: `sp` goes down by 4, and the value is stored there.',
    line: 'puts {0} on the stack',
    example: ['push r4  ; save r4', 'pop r4   ; and get it back'],
  },
  pop: {
    text: 'Takes the top value from the stack into a register. `sp` goes up by 4.',
    line: 'takes the top value from the stack into {0}',
    example: ['push r1  ; r1 onto the stack', 'pop r2   ; r2 has the value of r1'],
  },
  call: {
    text: 'Calls a subroutine: puts the address of the next instruction on the stack and jumps to the label or to the address in the register. `ret` leads back.',
    line: 'calls the subroutine at {target}',
    example: ['       call short  ; calls short', 'short: halt        ; execution goes on here'],
  },
  ret: {
    text: 'Ends a subroutine: takes the return address from the stack and jumps there. Before that, everything the subroutine put on the stack has to come off again.',
    line: 'takes the return address from the stack and jumps there',
    example: ['more:  add r0, 1  ; in the subroutine', '       ret        ; back to the caller'],
  },
  sys: {
    text: 'Makes a [system call](manual:systemaufrufe) of the machine: input, output, heap or random numbers. A result is in `r0`, other registers do not change.',
    line: 'system call {0}, a result is in r0',
    example: ['mov r0, 42     ; r0 = 42', 'sys WRITE_INT  ; prints 42'],
  },
  nop: {
    text: 'Does nothing. The machine just goes on to the next instruction.',
    line: 'does nothing',
    example: ['nop   ; nothing', 'halt  ; end'],
  },
  halt: {
    text: 'Ends the program. Without `halt` at the end the machine runs on past the code and reports an error.',
    line: 'ends the program',
    example: ['mov r0, 1  ; r0 = 1', 'halt       ; end'],
  },
};
