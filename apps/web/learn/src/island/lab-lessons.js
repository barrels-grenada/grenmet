// What the lab teaches. Each machine: a guess, steps to watch, parts to tap, then questions from the bank.
// view = [turn, height, radius that must fit, x, y, z]. tags = parts to label. need = something the learner does first.
import { FILES } from "./machines-b.js";
export const LESSONS = [
  { id: "tower", name: "Computer", title: "Take a computer apart", blurb: "Ten parts, and what each one does", quiz: ["BAR-204", "BAR-205", "BAR-206"],
    guess: { q: "Unplug a computer and it forgets what was on the screen, but not your files. Which part keeps the files?", a: "The hard disk or SSD", w: ["The RAM", "The processor"], y: "The hard disk and SSD are secondary storage. They keep data without power." },
    parts: {
      box: ["System unit", "The case. It holds and protects the parts."], side: ["Side panel", "Comes off so that you can reach the parts."], psu: ["Power supply", "Turns mains electricity into the low voltages that the parts need."],
      board: ["Motherboard", "The main circuit board. Every other part connects to it."], cpu: ["Processor (CPU)", "Follows the instructions in every program."], cooler: ["Cooler", "Metal fins and a fan that carry heat away from the processor."],
      ram: ["RAM", "Holds the programs and files that are open now. Empties without power."], gpu: ["Graphics card", "Works out the picture for the monitor."], hdd: ["Hard disk", "Keeps files on spinning magnetic disks, even without power."],
      ssd: ["SSD", "Keeps files in memory chips, even without power. No moving parts."], dvd: ["DVD drive", "Reads and writes optical disks with a laser."] },
    steps: [
      { t: "Open the case", p: "Unplug it first. The side slides off, and most of the inside is empty space. This box is called the system unit.", view: [.5, .22, 2.6, -.1, 1.7, 0], secs: 2.6, tags: ["box"] },
      { t: "Power supply", p: "The wall socket gives 230 volts. The power supply turns that into the low voltages that the parts need.", view: [.35, .28, 2.7, -1, 1.5, .4], secs: 2.4, tags: ["psu"] },
      { t: "Storage", p: "The hard disk, the SSD and the DVD drive keep your files when the power is off. This is secondary storage.", view: [.3, .3, 2.7, .9, 1.6, .4], secs: 2.8, tags: ["hdd", "ssd", "dvd"] },
      { t: "Main memory", p: "RAM holds the programs and files that are open now. It is fast, but it empties when the power goes.", view: [.15, .26, 2.6, .3, 2.5, .3], secs: 2.4, tags: ["ram"] },
      { t: "Processor", p: "Under the cooler is the central processing unit, or CPU. It follows the instructions in every program, and gets hot doing it.", view: [.15, .24, 2.6, -.4, 2.6, .5], secs: 3, tags: ["cooler", "cpu>|Processor"] },
      { t: "Graphics card and motherboard", p: "The graphics card works out the picture for the monitor. The motherboard is the large circuit board that connects everything.", view: [.2, .26, 3.1, -.4, 2, .3], secs: 3, tags: ["gpu", "board>"] },
      { t: "Every part", p: "Drag to turn the parts. Tap one to see what it does.", flat: "Here is every part with its name.", view: [.12, .24, 3.5, 0, 2, .4], secs: .4, tags: ["psu", "board>", "cpu|Processor", "cooler", "ram", "gpu", "hdd", "ssd", "dvd"], explore: true },
    ],
    find: { at: 7, view: [.12, .24, 3.5, 0, 2, .4], ask: [
      { q: "You press the power button and nothing happens: no lights, no fans. The wall socket works. Which part do you suspect first?", a: ["psu"], o: "1.10", y: "Without the power supply, no part gets electricity." },
      { q: "You open ten programs and the computer slows right down. Which part should you add more of?", a: ["ram"], o: "1.9", y: "Open programs live in RAM. When it fills up, the computer has to keep moving data to and from slower storage." },
      { q: "Which part follows the instructions in a program?", a: ["cpu"], o: "1.3", y: "The CPU fetches each instruction, works out what it means and carries it out." },
      { q: "Tap a part that keeps your files when the power is off.", a: ["hdd", "ssd", "dvd"], o: "1.3", y: "The hard disk, SSD and DVD are all secondary storage." },
      { q: "Which part do all the others connect to?", a: ["board"], o: "1.4", y: "The motherboard carries data between the processor, memory, storage and other devices." } ] },
    end: "You took a computer apart, and you know what each part is for." },

  { id: "cpu", name: "Processor", title: "Watch a processor think", blurb: "Fetch, decode, execute", quiz: ["BAR-207", "BAR-208", "BAR-209"],
    guess: { q: "A program adds 12 and 8. Both numbers are in memory. What does the processor do first?", a: "Fetch an instruction that tells it what to do", w: ["Add the two numbers", "Show 20 on the screen"], y: "A processor does nothing without an instruction. It fetches one, decodes it, then executes it." },
    parts: {
      ram: ["Memory (RAM)", "Numbered boxes. Some hold instructions, some hold data."], cu: ["Control unit", "Fetches and decodes instructions, and directs the other parts."], alu: ["Arithmetic logic unit (ALU)", "Does sums and compares values."],
      reg: ["Registers", "A few very fast places for the values in use right now."], bus: ["Bus", "The wires that carry data between memory and the processor."] },
    steps: [
      { t: "Under the lid", p: "The metal lid spreads the heat. Under it is a small chip, drawn here much larger than life. Memory is on the left.", view: [.2, .8, 3.8, -.2, .4, 0], secs: 2.4, tags: ["ram"] },
      { t: "Three working areas", p: "The control unit reads instructions. The arithmetic logic unit, or ALU, does sums and comparisons. Registers hold the values in use right now.", view: [.1, .95, 2.5, 1.6, .3, 0], secs: 3, tags: ["cu", "alu", "reg"] },
      { t: "Fetch", p: "The control unit asks memory for the instruction in box 0. A copy comes back: LOAD 3.", view: [.03, 1.1, 3.7, -.1, .3, 0], secs: 3.4, tags: [] },
      { t: "Decode", p: "The control unit works out what LOAD 3 means: copy the number in box 3 into a register. It alerts the parts it needs.", view: [.03, 1.1, 3.7, -.1, .3, 0], secs: 3, tags: [] },
      { t: "Execute", p: "The number 12 is copied from box 3 into a register. Box 3 still holds 12.", view: [.03, 1.1, 3.7, -.1, .3, 0], secs: 3, tags: [] },
      { t: "Go round again", p: "The next instruction is ADD 4. The 8 from box 4 joins the 12 in the ALU, and the answer, 20, goes to a register.", view: [.03, 1.1, 3.7, -.1, .3, 0], secs: 7.5, tags: [] },
      { t: "Store the answer", p: "STORE 5 sends 20 to box 5 in memory. Three instructions took three trips round the same cycle: fetch, decode, execute.", view: [.03, 1.1, 3.7, -.1, .3, 0], secs: 4.4, tags: [] },
      { t: "At full speed", p: "A 3 GHz processor has a clock that ticks 3 billion times a second. That is how such small steps can run a video game.", view: [.2, .9, 3.8, -.1, .3, 0], secs: 3, tags: [], loop: true },
    ],
    find: { at: 7, view: [.08, 1, 3.8, -.1, .3, 0], lead: "Be the control unit. Run one more instruction.", ask: [
      { q: "You need the next instruction. Where is it waiting?", a: ["ram"], o: "1.4", y: "Instructions and data both wait in memory until the processor asks for them." },
      { q: "The instruction has arrived. Which part works out what it means?", a: ["cu"], o: "1.3", y: "Decoding is the control unit's job." },
      { q: "It says: is the customer's age 18 or more? Which part compares the two numbers?", a: ["alu"], o: "1.3", y: "The L in ALU stands for logic. It compares values as well as doing sums." },
      { q: "You need that result again in a moment. Which part of the processor holds it?", a: ["reg"], o: "1.3", y: "Registers are inside the processor, so they are faster to reach than memory." } ] },
    end: "You ran a program one instruction at a time, the way a processor does." },

  { id: "memory", name: "Memory", title: "Cut the power", blurb: "Why RAM forgets and ROM doesn't", quiz: ["BAR-210", "BAR-211", "BAR-212"],
    guess: { q: "You are typing an essay and the electricity goes. You never saved it. Where was the essay?", a: "In RAM", w: ["In ROM", "On the hard disk"], y: "Work that isn't saved is only in RAM, and RAM needs electricity to remember." },
    parts: {
      ram: ["RAM", "Holds what you are working on now. It forgets when the power goes."], rom: ["ROM", "Holds the instructions that start the computer. It remembers without power. In many computers this is now a chip that the maker can update."],
      disk: ["Hard disk", "Secondary storage. Keeps what you save."], cpu: ["Processor (CPU)", "Needs instructions before it can do anything."], power: ["Power switch", "Electricity for the whole computer."] },
    steps: [
      { t: "Switch it on", p: "RAM, on the left, starts empty. ROM, on the right, already holds instructions that the maker put there.", view: [.12, .3, 3.5, .5, 1.1, .3], secs: 2.4, tags: ["ram", "rom"] },
      { t: "ROM starts the computer", p: "A processor can do nothing without instructions. The first ones come from ROM.", view: [.2, .36, 3, .7, .9, .5], secs: 2.8, tags: ["rom", "cpu"] },
      { t: "Type a word", ask: "Type a short word to put in memory.", need: "word", p: "Each letter becomes eight bits, in the column below it. A lit cell is a 1 and a dark one is a 0.", view: [.02, .12, 2.1, -1.75, 1.45, 0], secs: 4, tags: [] },
      { t: "Save it?", ask: "Your word is only in RAM. What will you do?", need: "save", p: "", view: [.1, .32, 3.5, .1, .95, .5], secs: 2.8, tags: ["ram", "disk"],
        after: (c) => (c.saved ? "A copy is now on the disk. RAM still has its own copy." : "You carried on without saving. The only copy is in RAM.") },
      { t: "The power goes", p: "RAM needs electricity to remember, so its cells drain in moments. ROM and the disk keep what they hold.", view: [.1, .32, 3.5, .1, .95, .5], secs: 3.4, tags: ["ram", "rom", "disk"] },
      { t: "The power comes back", p: "", view: [.1, .32, 3.5, .1, .95, .5], secs: 5, tags: ["ram", "disk"], again: true,
        after: (c) => (c.saved ? "RAM came back empty. Because you had saved, your word could be copied back from the disk." : "RAM came back empty, and there was no other copy. Your word is gone.") },
    ],
    note: "Simplified. This RAM has 64 cells. A phone with 4 GB of RAM has more than 30 billion.",
    find: { at: 2, view: [.1, .32, 3.5, .1, .95, .5], ask: [
      { q: "Which part loses everything when the power goes?", a: ["ram"], o: "1.3", y: "RAM is volatile: it forgets without power." },
      { q: "Which part holds the instructions that start the computer?", a: ["rom"], o: "1.3", y: "ROM keeps them without power, so they are ready each time." },
      { q: "You want to finish this essay next week. Where must a copy be kept?", a: ["disk"], o: "1.3", y: "Saving copies your work from RAM to secondary storage." },
      { q: "You are editing a photo right now. Which part is holding it while you work?", a: ["ram"], o: "1.4", y: "Opening a file copies it from storage into RAM, where the processor can reach it quickly." } ] },
    end: "You saw why unsaved work disappears, and what starts a computer." },

  { id: "disk", name: "Hard disk", title: "Open a hard disk", blurb: "How it finds one file among thousands", quiz: ["BAR-213", "BAR-214", "BAR-215"],
    guess: { q: "A hard disk holds a photo, a song and your homework. You open the homework. What does the disk do?", a: "Goes straight to the homework", w: ["Reads the photo and song first", "Turns off until you save"], y: "A disk can jump to any file. That is called direct access." },
    parts: {
      case: ["Sealed case", "Keeps out dust, which would ruin the disk."], lid: ["Lid", "Sealed at the factory to keep out dust."], platter: ["Platter", "A spinning disk with a magnetic coating. Your data is stored here."], arm: ["Arm", "Swings the head to the right track."],
      head: ["Read/write head", "Senses and changes the magnetic spots as they pass."], tape: ["Magnetic tape", "Cheap storage for backups and archives. It must be wound to the right place."] },
    steps: [
      { t: "Take off the lid", p: "Never do this to a disk that you want to keep. A speck of dust can ruin it.", view: [.3, .7, 3, 0, .5, .1], secs: 2.4, tags: ["lid"] },
      { t: "The platters spin", p: "Each platter has a magnetic coating. Many disks spin 7,200 times a minute. This one is slowed down so that you can see it.", view: [.25, .8, 2.7, 0, .5, 0], secs: 3.4, tags: ["platter"], loop: true },
      { t: "Find the track", ask: "Which file do you want?", need: "file", p: "The arm swings the head to the right ring. Each ring is called a track.", view: [.1, 1.05, 2.5, .1, .5, .1], secs: 3, tags: ["arm", "head|Head"], loop: true },
      { t: "Wait for it to come round", p: "The head stays where it is. The platter turns until the start of the file is underneath. On a real disk this takes a few thousandths of a second.", view: [.1, 1.05, 2.3, 0, .5, .1], secs: 3.4, tags: ["head|Head"] },
      { t: "Read the spots", p: "Each tiny spot is magnetised one way or the other. The head senses the pattern, and the disk turns it into 0s and 1s.", view: [.15, .85, 1.7, .3, .8, 0], secs: 5, tags: ["head|Head"] },
      { t: "Disk against tape", p: "Now open another file. The disk goes straight to it: direct access. The tape has to wind past everything before it: sequential access.", view: [.1, .85, 3, 0, .3, .8], secs: 6, tags: ["head|Head", "tape|Tape"] },
      { t: "Why a bump is dangerous", p: "The head floats above the platter, with a gap far thinner than a hair. A knock can make them touch and scrape data away. An SSD has no moving parts, so it copes better.", view: [.15, .85, 2.2, .1, .6, .1], secs: 3.4, tags: ["head|Head", "platter"], loop: true },
    ],
    find: { at: 6, view: [.1, .85, 3, 0, .3, .8], ask: [
      { q: "Which part holds the data?", a: ["platter"], o: "1.3", y: "The data is a pattern of magnetic spots on the platter's coating." },
      { q: "Which part senses the magnetic spots?", a: ["head"], o: "1.3", y: "The read/write head also changes the spots when you save." },
      { q: "You open a different file. Which part swings the head to a new track?", a: ["arm"], o: "1.3", y: "Moving the arm is one reason a hard disk is slower than an SSD." },
      { q: "A company keeps old payroll records for years and reads them in order. Which would hold them cheaply?", a: ["tape"], o: "1.15", y: "Tape suits archives, because they are read from start to end. For quick access in any order, use a disk." } ] },
    end: "You found a file by its track, and saw why tape is slower and why bumps matter." },

  { id: "printer", name: "Laser printer", title: "Print with light", blurb: "Your own word, from laser to paper", quiz: ["BAR-216", "BAR-217", "BAR-218"],
    guess: { q: "What makes a laser printer's powder stick in the right places?", a: "Static electricity", w: ["Wet glue", "A stamp with the letters on it"], y: "The laser changes the static charge on the drum, and the powder is pulled to those spots." },
    parts: {
      body: ["Case", "Keeps out light and dust."], tray: ["Paper tray", "Holds the paper and feeds one sheet at a time."], drum: ["Drum", "Holds the page as a pattern of static electricity."], charge: ["Charging roller", "Covers the drum with static electricity."],
      laser: ["Laser and mirror", "Draw the page on the drum with light."], toner: ["Toner cartridge", "Holds the powder that makes the print."], transfer: ["Transfer roller", "Pulls the toner from the drum onto the paper."], fuser: ["Fuser", "Hot rollers that melt the toner into the paper."], paper: ["Paper", "Picks up the toner as it rolls past the drum."] },
    steps: [
      { t: "Take off the case", p: "Paper waits in the tray at the bottom. The green drum in the middle does the main work.", view: [.28, .2, 3, 0, 1.6, 0], secs: 2.4, tags: ["tray", "drum"] },
      { t: "Charge the drum", p: "A roller covers the drum with static electricity, like a balloon rubbed on your hair. The white marks show the charge.", view: [.45, .32, 1.7, 0, 1.75, .2], secs: 3.4, tags: ["charge"] },
      { t: "Draw with light", ask: "Type a word to print.", need: "word", p: "A spinning mirror sweeps the laser beam across the drum. Where the light lands, the charge leaks away. The word is back to front.", view: [-.5, .62, 1.8, -.5, 2.1, .1], secs: 5, tags: ["laser"] },
      { t: "Add toner", p: "Toner is a fine, dry powder. It sticks only where the laser drew. The cartridge fades so that you can see the word on the drum.", view: [-.95, .1, 1.6, -.4, 1.7, 0], secs: 4.4, tags: ["toner"] },
      { t: "Move it to the paper", p: "The paper rolls under the drum. A charged roller underneath pulls the toner onto the paper.", view: [.5, .42, 2, .3, 1.4, .2], secs: 5, tags: ["transfer"] },
      { t: "Melt it in", p: "The toner is still loose powder. Hot rollers, at about 200 °C, melt it and press it into the paper.", view: [.3, .72, 1.9, .9, 1.5, .1], secs: 4, tags: ["fuser"] },
      { t: "Your page", p: "The page comes out warm and dry. There is no wet ink to smear, and the drum is ready for the next page.", view: [.1, .25, 3.2, .1, 2.6, .6], secs: 4.4, tags: [] },
    ],
    find: { at: 1, view: [.28, .22, 2.9, 0, 1.6, 0], lead: "The school's printer has a fault. Tap the part to blame.", ask: [
      { q: "The words come off when you rub the page.", a: ["fuser"], o: "1.10", y: "If the fuser isn't hot enough, the toner stays as loose powder." },
      { q: "The pages come out blank, although the printer sounds normal.", a: ["toner"], o: "1.10", y: "The toner has probably run out. Changing the cartridge is a repair that you can do yourself." },
      { q: "The printer's screen says: load paper.", a: ["tray"], o: "1.10", y: "Fill the tray, and check that the paper is flat and the tray is pushed right in." },
      { q: "The same mark repeats down every page. The round part that the laser draws on is scratched.", a: ["drum"], o: "1.10", y: "The drum turns several times for each page, so one scratch prints again and again." } ] },
    end: "You printed a page with light, static electricity, powder and heat." },
];
export { FILES };
