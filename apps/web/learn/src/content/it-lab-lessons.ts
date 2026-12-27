import type { Lesson } from "@/content/types";

export const itLabLessons: readonly Lesson[] = [
  {
    slug: "computer-systems",
    number: 1,
    strand: "Computer Systems",
    shortTitle: "Computer Systems",
    title: "Match the computer to the job",
    description:
      "See how input, processing, storage and output work together, then judge a computer by what somebody needs it for.",
    objective:
      "Describe the main parts of a computer system and recommend one for a stated user and budget.",
    minutes: 12,
    topics: [
      "Input, process, output, storage",
      "Processor and memory",
      "Storage",
      "Validation and verification",
      "Choosing a system",
    ],
    keyIdeas: [
      {
        title: "Four jobs, one system",
        body: "Input brings data in, the processor works on it, storage keeps it and output shows the result. Every device you meet does at least one of these jobs.",
      },
      {
        title: "Memory is not storage",
        body: "RAM holds what the computer is using now and is cleared when the power goes. A solid-state drive or hard disk keeps files when the power is off.",
      },
      {
        title: "Checked twice, for two reasons",
        body: "Validation asks whether data is reasonable, such as a month between 1 and 12. Verification asks whether it was copied correctly from the source.",
      },
    ],
    example: {
      prompt:
        "A student in Sauteurs has EC$1,800 for a laptop for schoolwork. The power goes out now and then. Laptop A costs EC$1,750 with 8 GB of RAM and a 256 GB solid-state drive. Laptop B costs EC$1,700 with 4 GB of RAM and a 1 TB hard disk.",
      steps: [
        "List the needs: documents, browsing and video lessons, a working battery and a price under EC$1,800.",
        "Compare what affects daily use: 8 GB of RAM lets more programs stay open, and a solid-state drive opens files faster than a hard disk.",
        "Check what is given up: Laptop B stores more, but school files are small and can be backed up to a flash drive.",
        "Check the budget: both fit, but neither price includes a bag, a flash drive or repairs.",
      ],
      answer:
        "Laptop A suits this student better. Before buying, ask about the battery and the warranty, because the details given do not mention them.",
    },
    questions: [
      {
        id: "it-computer-systems-1",
        prompt:
          "Keisha is typing an essay and has not saved it when the power fails on her desktop computer. Why is the new text lost?",
        options: [
          {
            id: "a",
            label: "The keyboard erased it",
          },
          {
            id: "b",
            label: "It was only in RAM, which needs power",
          },
          {
            id: "c",
            label: "The hard disk is cleared at every start",
          },
          {
            id: "d",
            label: "The monitor had not finished showing it",
          },
        ],
        correctOptionId: "b",
        hint: "Where does a computer keep work that has not been saved?",
        explanation:
          "Unsaved work is held in RAM. RAM is volatile, so its contents disappear when the power stops.",
      },
      {
        id: "it-computer-systems-2",
        prompt: "A form refuses an age of 214. Which check has it made?",
        options: [
          {
            id: "a",
            label: "Range check",
          },
          {
            id: "b",
            label: "Double entry",
          },
          {
            id: "c",
            label: "Proofreading",
          },
          {
            id: "d",
            label: "Backup",
          },
        ],
        correctOptionId: "a",
        hint: "The value is a number, but it is far too big.",
        explanation:
          "A range check is a validation check. It accepts only values between set limits, such as 0 to 120.",
      },
      {
        id: "it-computer-systems-3",
        prompt: "Which one is system software?",
        options: [
          {
            id: "a",
            label: "A word processor",
          },
          {
            id: "b",
            label: "A photo editor",
          },
          {
            id: "c",
            label: "A spreadsheet",
          },
          {
            id: "d",
            label: "An operating system",
          },
        ],
        correctOptionId: "d",
        hint: "One of these runs the computer so that the others can work.",
        explanation:
          "The operating system manages the hardware and runs other programs. The other three are application software, used for a particular task.",
      },
    ],
  },
  {
    slug: "networks-and-security",
    number: 2,
    strand: "Networks and Security",
    shortTitle: "Networks and Security",
    title: "Connect a small office and keep it safe",
    description:
      "Learn what joins computers together, what happens when you open a web page and how to protect a small network.",
    objective:
      "Identify the parts of a small network and choose sensible protection against common threats.",
    minutes: 14,
    topics: [
      "LAN and WAN",
      "Switches, routers and modems",
      "The web",
      "Threats and countermeasures",
      "Backups",
    ],
    keyIdeas: [
      {
        title: "Size gives the network its name",
        body: "A LAN covers one place, such as a school. A WAN joins places that are far apart. The Internet joins networks all over the world.",
      },
      {
        title: "The web runs on the Internet",
        body: "A browser asks a web server for a page by its URL. The web is one service on the Internet. Email and video calls are others.",
      },
      {
        title: "A threat needs a weakness",
        body: "A threat is something that could do harm. A vulnerability is the weakness it uses. A countermeasure lowers the chance of harm or the damage done.",
      },
    ],
    example: {
      prompt:
        "A small clinic in Gouyave has three computers and one printer. Staff want to share the printer, reach the Internet and be able to recover if a computer is stolen.",
      steps: [
        "Join the computers and the printer with a switch, or with a wireless access point. That makes a LAN.",
        "Connect the LAN to the Internet through a router. Many Internet providers supply a modem and router in one box.",
        "Limit who gets in: each person has an account with a strong password, and the Wi-Fi is encrypted.",
        "Prepare for loss: back up every day, keep one copy away from the building and practise restoring it.",
      ],
      answer:
        "A LAN with a router meets the need. The backup kept elsewhere is what brings the records back after a theft. Encrypting the computers helps keep a thief from reading them.",
    },
    questions: [
      {
        id: "it-networks-and-security-1",
        prompt:
          "A message says your bank account will close today unless you tap a link and enter your PIN. What is the safest next step?",
        options: [
          {
            id: "a",
            label: "Tap the link to see if it looks real",
          },
          {
            id: "b",
            label: "Reply and ask who sent it",
          },
          {
            id: "c",
            label: "Call the bank on a number you already trust",
          },
          {
            id: "d",
            label: "Send it to friends to warn them",
          },
        ],
        correctOptionId: "c",
        hint: "Use a way of checking that the sender of the message does not control.",
        explanation:
          "This has the signs of phishing: urgency, a link and a request for a secret. Contact the bank by a route you already know.",
      },
      {
        id: "it-networks-and-security-2",
        prompt:
          "Which device passes data between a home network and the Internet?",
        options: [
          {
            id: "a",
            label: "Router",
          },
          {
            id: "b",
            label: "Scanner",
          },
          {
            id: "c",
            label: "Monitor",
          },
          {
            id: "d",
            label: "Microphone",
          },
        ],
        correctOptionId: "a",
        hint: "It sits between two networks.",
        explanation:
          "A router passes data between networks, here the home LAN and the Internet provider's network.",
      },
      {
        id: "it-networks-and-security-3",
        prompt:
          "Ransomware has locked every file on a school computer. What helps the school most to get its files back?",
        options: [
          {
            id: "a",
            label: "A longer password",
          },
          {
            id: "b",
            label: "A recent backup kept separately",
          },
          {
            id: "c",
            label: "A faster processor",
          },
          {
            id: "d",
            label: "A new browser",
          },
        ],
        correctOptionId: "b",
        hint: "Think about recovery, not prevention.",
        explanation:
          "A clean backup that the attack could not reach lets the school restore its files. A strong password helps earlier, by making some attacks harder.",
      },
    ],
  },
  {
    slug: "digital-society-and-ai",
    number: 3,
    strand: "Technology and Society",
    shortTitle: "Digital Society and AI",
    title: "Ask who gains, who loses and who decides",
    description:
      "Look at how technology changes work and daily life, and at what artificial intelligence can and cannot be trusted to do.",
    objective:
      "Weigh the effects of a technology on people and explain why the output of an AI tool must be checked.",
    minutes: 12,
    topics: [
      "Automation and jobs",
      "Privacy",
      "Copyright",
      "How AI tools work",
      "Bias",
    ],
    keyIdeas: [
      {
        title: "Jobs are made of tasks",
        body: "Technology usually takes over some tasks in a job before it replaces the whole job. List the tasks first, then ask which ones change.",
      },
      {
        title: "Fluent is not the same as true",
        body: "A generative AI tool produces likely words from patterns in its training data. It can state something false with full confidence.",
      },
      {
        title: "Being able to copy is not permission",
        body: "Work found online normally belongs to somebody. Look for a licence, ask the owner or make your own.",
      },
    ],
    example: {
      prompt:
        "A guest house in Grand Anse wants an AI tool to answer visitors' messages. The owner asks if it can also decide who gets a refund.",
      steps: [
        "Name the benefit: visitors get quick answers at night to common questions, such as check-in time.",
        "Name the risk: the tool could invent a rule or a price that the guest house never set.",
        "Protect people: do not feed passport numbers or card details into it.",
        "Draw the line: a refund affects somebody's money, so a person decides it and can explain why.",
      ],
      answer:
        "Use the tool for common questions, with answers taken from approved information. Pass refunds and complaints to a member of staff.",
    },
    questions: [
      {
        id: "it-digital-society-and-ai-1",
        prompt:
          "An AI tool gives you the name of a book for your project. What should you do before you list it as a source?",
        options: [
          {
            id: "a",
            label: "Trust it if the title sounds right",
          },
          {
            id: "b",
            label: "Ask the same tool if it is sure",
          },
          {
            id: "c",
            label: "Change a few words in the title",
          },
          {
            id: "d",
            label: "Find the book in a library or publisher's list",
          },
        ],
        correctOptionId: "d",
        hint: "Go to a source that does not depend on the tool.",
        explanation:
          "AI tools can invent books that do not exist. Checking an independent record shows that the book is real, and reading it shows whether it supports your point.",
      },
      {
        id: "it-digital-society-and-ai-2",
        prompt:
          "A program for sorting job applications learned from ten years of a company's hiring, when almost only men were hired. What is the main worry?",
        options: [
          {
            id: "a",
            label: "It will run too slowly",
          },
          {
            id: "b",
            label: "It may repeat the old unfairness",
          },
          {
            id: "c",
            label: "It will use too much paper",
          },
          {
            id: "d",
            label: "It cannot read English",
          },
        ],
        correctOptionId: "b",
        hint: "What pattern would it learn from those ten years?",
        explanation:
          "A system trained on unfair past decisions can repeat them. This is bias in the training data.",
      },
      {
        id: "it-digital-society-and-ai-3",
        prompt:
          "Self-service tills open in a supermarket. Which statement describes both sides fairly?",
        options: [
          {
            id: "a",
            label: "Every worker will lose their job",
          },
          {
            id: "b",
            label: "Nothing will change for anybody",
          },
          {
            id: "c",
            label:
              "Some shoppers may wait less, while some cashiers' work may be cut or changed",
          },
          {
            id: "d",
            label: "Only the shop owner is affected",
          },
        ],
        correctOptionId: "c",
        hint: "Look for a gain, a loss and careful words.",
        explanation:
          "A fair answer names the people who gain and the people who may lose, and does not claim more than is known.",
      },
    ],
  },
  {
    slug: "documents-and-web-pages",
    number: 4,
    strand: "Documents and Web Pages",
    shortTitle: "Documents and Web Pages",
    title: "Make information easy to read and use",
    description:
      "Use the right tool for letters, forms and simple web pages, and make them work for everybody who needs them.",
    objective:
      "Choose suitable document and web page features for a stated audience and purpose.",
    minutes: 12,
    topics: [
      "Styles and headings",
      "Mail merge",
      "Fillable forms",
      "Links and HTML",
      "Accessibility",
    ],
    keyIdeas: [
      {
        title: "Start with the reader",
        body: "Decide who will read it and what they must do next. Layout, length and words follow from that.",
      },
      {
        title: "Styles do more than decorate",
        body: "A heading style gives a document structure. The program can then build a table of contents, and a screen reader can move from heading to heading.",
      },
      {
        title: "One letter, many people",
        body: "Mail merge joins one main document with a list of names and details, so that each person gets their own copy.",
      },
    ],
    example: {
      prompt:
        "A youth club in Carriacou must invite 60 parents to a meeting, by name, and collect each parent's choice of time.",
      steps: [
        "Write one letter as the main document, with places for the parent's name and the child's name.",
        "Keep the 60 names in a table with one row for each parent. That table is the data source.",
        "Merge the two and read a few finished letters before printing them all.",
        "Collect the answers with a fillable form that has a drop-down list of times, so that every answer matches a real choice.",
      ],
      answer:
        "Mail merge makes the 60 letters from one document. The drop-down list keeps the answers clean enough to count.",
    },
    questions: [
      {
        id: "it-documents-and-web-pages-1",
        prompt:
          "You want a report's table of contents to update when a page number changes. What must you do first?",
        options: [
          {
            id: "a",
            label: "Type the page numbers by hand",
          },
          {
            id: "b",
            label: "Put the report in two columns",
          },
          {
            id: "c",
            label: "Make the headings bigger and bold",
          },
          {
            id: "d",
            label: "Apply heading styles to the headings",
          },
        ],
        correctOptionId: "d",
        hint: "The program needs to know which lines are headings.",
        explanation:
          "A table of contents made by the program looks for heading styles. Bold text only looks like a heading.",
      },
      {
        id: "it-documents-and-web-pages-2",
        prompt: "Why should a photograph on a web page have alternative text?",
        options: [
          {
            id: "a",
            label:
              "Screen readers can read it to people who cannot see the picture",
          },
          {
            id: "b",
            label: "It makes the picture larger",
          },
          {
            id: "c",
            label: "It stops people from saving the picture",
          },
          {
            id: "d",
            label: "It changes the picture's colours",
          },
        ],
        correctOptionId: "a",
        hint: "Think of a visitor who hears the page.",
        explanation:
          "Alternative text describes the picture in words. A screen reader speaks it, and a browser shows it if the picture does not load.",
      },
      {
        id: "it-documents-and-web-pages-3",
        prompt: "In HTML, which tag makes a link to another page?",
        options: [
          {
            id: "a",
            label: "<p>",
          },
          {
            id: "b",
            label: "<img>",
          },
          {
            id: "c",
            label: "<a>",
          },
          {
            id: "d",
            label: "<h1>",
          },
        ],
        correctOptionId: "c",
        hint: "It is short for anchor.",
        explanation:
          "The <a> tag makes a link, and its href attribute holds the address. <p> is a paragraph, <img> a picture and <h1> a main heading.",
      },
    ],
  },
  {
    slug: "spreadsheets",
    number: 5,
    strand: "Spreadsheets",
    shortTitle: "Spreadsheets",
    title: "Let the sheet do the arithmetic",
    description:
      "Build formulas that can be copied safely, choose the right function and check that the answer makes sense.",
    objective:
      "Write and test formulas that use cell references, functions and conditions.",
    minutes: 15,
    topics: [
      "Cells and ranges",
      "Relative and absolute references",
      "SUM, AVERAGE, COUNTIF and IF",
      "Sorting and filtering",
      "Charts",
    ],
    keyIdeas: [
      {
        title: "Point to cells, not numbers",
        body: "=B2*C2 still works when the price changes. =4*12 has to be typed again.",
      },
      {
        title: "A dollar sign holds a reference still",
        body: "When you copy a formula down, B2 becomes B3. $F$1 stays $F$1. Use it for one value that every row shares.",
      },
      {
        title: "Test with an answer you know",
        body: "Try the formula on a row that you can work out in your head before you trust it on 500 rows.",
      },
    ],
    example: {
      prompt:
        "A market vendor in St George's lists the quantity sold in column B and the price in column C, for rows 2 to 6. Cell F1 holds a 10% discount as 0.1. Column D must show each amount after the discount.",
      steps: [
        "Work out the first row without the discount: =B2*C2.",
        "Take off the discount: =B2*C2*(1-F1).",
        "Hold the discount cell still before you copy the formula down: =B2*C2*(1-$F$1).",
        "Test it: 10 mangoes at $2.00 come to $20.00, and 10% off leaves $18.00.",
        "Add the column up: =SUM(D2:D6).",
      ],
      answer:
        "Put =B2*C2*(1-$F$1) in D2 and copy it down to D6. Without the dollar signs, row 3 would look for the discount in F2, which is empty, and give no discount.",
    },
    questions: [
      {
        id: "it-spreadsheets-1",
        prompt: "Cell D2 holds =B2*$E$1. You copy it to D5. What does D5 hold?",
        options: [
          {
            id: "a",
            label: "=B2*$E$1",
          },
          {
            id: "b",
            label: "=B5*$E$1",
          },
          {
            id: "c",
            label: "=B5*$E$4",
          },
          {
            id: "d",
            label: "=E5*$B$1",
          },
        ],
        correctOptionId: "b",
        hint: "Only the reference without dollar signs moves.",
        explanation:
          "The formula moved down three rows, so B2 became B5. The dollar signs kept $E$1 as it was.",
      },
      {
        id: "it-spreadsheets-2",
        prompt:
          "Cells B2 to B31 hold test marks. Which formula counts the marks that are 50 or more?",
        options: [
          {
            id: "a",
            label: "=SUM(B2:B31)",
          },
          {
            id: "b",
            label: "=COUNT(B2:B31)",
          },
          {
            id: "c",
            label: '=COUNTIF(B2:B31,">=50")',
          },
          {
            id: "d",
            label: "=AVERAGE(B2:B31)",
          },
        ],
        correctOptionId: "c",
        hint: "You need to count, but only when a condition is met.",
        explanation:
          "COUNTIF counts the cells in a range that meet a condition. COUNT would count every mark.",
      },
      {
        id: "it-spreadsheets-3",
        prompt:
          "You have one rainfall total for each month of the year and want to show how it rose and fell. Which chart fits best?",
        options: [
          {
            id: "a",
            label: "Line chart",
          },
          {
            id: "b",
            label: "Pie chart",
          },
          {
            id: "c",
            label: "A table with no chart",
          },
          {
            id: "d",
            label: "Pie chart with a legend",
          },
        ],
        correctOptionId: "a",
        hint: "You are showing change over time.",
        explanation:
          "A line chart shows change over time. A pie chart shows parts of one whole.",
      },
    ],
  },
  {
    slug: "databases",
    number: 6,
    strand: "Databases",
    shortTitle: "Databases",
    title: "Store each fact once and find it fast",
    description:
      "Split information into tables, join them with keys and ask questions with queries.",
    objective:
      "Design two related tables with suitable keys and describe a query that answers a question.",
    minutes: 15,
    topics: [
      "Tables, records and fields",
      "Data types",
      "Primary and foreign keys",
      "Relationships",
      "Queries and reports",
    ],
    keyIdeas: [
      {
        title: "A record is one thing",
        body: "Each row is one record, such as one member. Each column is one field, such as the date they joined.",
      },
      {
        title: "A primary key is never repeated",
        body: "Two people can share a name. A member number belongs to one person only, so it can pick out one record.",
      },
      {
        title: "Store a fact in one place",
        body: "If a phone number sits in ten rows, a change can miss one of them. Keep it in one table and link to it.",
      },
    ],
    example: {
      prompt:
        "A village library in Victoria keeps one long list of loans. A member's name and phone number are typed again each time they borrow a book.",
      steps: [
        "Find the repeated facts: the name and phone number belong to the member, not to the loan.",
        "Make a Members table: MemberID, Name, Phone. MemberID is the primary key.",
        "Make a Loans table: LoanID, MemberID, BookTitle, DateDue, Returned. LoanID is the primary key.",
        "Join them: MemberID in Loans is a foreign key. One member can have many loans.",
        "Ask a question: show Name, Phone and BookTitle where DateDue is before today and Returned is No.",
      ],
      answer:
        "With two linked tables, a new phone number is changed once. The query then gives the librarian a list of people to call.",
    },
    questions: [
      {
        id: "it-databases-1",
        prompt: "Which field is the best primary key for a table of students?",
        options: [
          {
            id: "a",
            label: "Student number",
          },
          {
            id: "b",
            label: "Surname",
          },
          {
            id: "c",
            label: "Date of birth",
          },
          {
            id: "d",
            label: "Class",
          },
        ],
        correctOptionId: "a",
        hint: "Which one can never be the same for two students?",
        explanation:
          "A student number is given to one student only. Surnames, birthdays and classes can be shared.",
      },
      {
        id: "it-databases-2",
        prompt:
          "One farmer can own many plots of land, and each plot has one owner. Where does the foreign key go?",
        options: [
          {
            id: "a",
            label: "In neither table",
          },
          {
            id: "b",
            label: "In the Farmers table, one for each plot",
          },
          {
            id: "c",
            label: "In a separate file",
          },
          {
            id: "d",
            label: "In the Plots table, holding the farmer's ID",
          },
        ],
        correctOptionId: "d",
        hint: "It goes on the side that says many.",
        explanation:
          "Each plot has exactly one owner, so each row in Plots can hold one FarmerID that points to the Farmers table.",
      },
      {
        id: "it-databases-3",
        prompt:
          "A query must list members who live in Grenville and have paid. Which condition is right?",
        options: [
          {
            id: "a",
            label: 'Town = "Grenville" OR Paid = Yes',
          },
          {
            id: "b",
            label: 'Town = "Grenville" AND Paid = Yes',
          },
          {
            id: "c",
            label: 'Town = "Grenville"',
          },
          {
            id: "d",
            label: "NOT Paid = Yes",
          },
        ],
        correctOptionId: "b",
        hint: "Both things must be true for the same person.",
        explanation:
          "AND keeps a record only when both conditions are true. OR would also list people from Grenville who have not paid, and people from other towns who have.",
      },
    ],
  },
  {
    slug: "algorithms",
    number: 7,
    strand: "Problem Solving",
    shortTitle: "Algorithms",
    title: "Plan the steps before you write the code",
    description:
      "Break a problem into input, process and output, then write and trace the steps that solve it.",
    objective:
      "Write an algorithm with selection and repetition, and check it with a trace table.",
    minutes: 15,
    topics: [
      "Input, process, output",
      "Pseudocode and flowcharts",
      "Selection",
      "Loops",
      "Trace tables",
    ],
    keyIdeas: [
      {
        title: "Say what goes in and what comes out",
        body: "List the inputs, the outputs and the work between them. If you cannot name the output, you do not have the problem yet.",
      },
      {
        title: "Three building blocks",
        body: "Sequence does steps in order. Selection chooses with IF. Repetition repeats with FOR or WHILE.",
      },
      {
        title: "A trace table finds mistakes",
        body: "Follow the steps by hand and write down each variable as it changes. Mistakes show up before any code is typed.",
      },
    ],
    example: {
      prompt:
        "A bus conductor wants the total fares for a trip. The fare is $2.50 for a child under 12 and $4.00 for everybody else. Trace the steps for three passengers aged 9, 30 and 12.",
      steps: [
        "Input: the age of each passenger. Output: the total fares.",
        "Start with total = 0, then repeat for each passenger: IF age < 12 THEN add 2.50, ELSE add 4.00.",
        "Age 9: 9 < 12 is true, so total becomes 2.50.",
        "Age 30: 30 < 12 is false, so total becomes 6.50.",
        "Age 12: 12 < 12 is false, so total becomes 10.50.",
      ],
      answer:
        "The total is $10.50. The passenger aged 12 is the important test, because 12 sits right on the edge of the rule.",
    },
    questions: [
      {
        id: "it-algorithms-1",
        prompt:
          "total starts at 0. A loop runs for n = 1, 2, 3 and 4, and each time adds n to total. What is total at the end?",
        options: [
          {
            id: "a",
            label: "4",
          },
          {
            id: "b",
            label: "6",
          },
          {
            id: "c",
            label: "10",
          },
          {
            id: "d",
            label: "24",
          },
        ],
        correctOptionId: "c",
        hint: "Write down total after each turn: 1, then 3, and so on.",
        explanation:
          "The total goes 1, 3, 6, 10. Adding 1, 2, 3 and 4 gives 10.",
      },
      {
        id: "it-algorithms-2",
        prompt:
          "A rule says that a parcel over 20 kg costs extra. Which set of weights tests the rule best?",
        options: [
          {
            id: "a",
            label: "5, 6 and 7 kg",
          },
          {
            id: "b",
            label: "19, 20 and 21 kg",
          },
          {
            id: "c",
            label: "50, 60 and 70 kg",
          },
          {
            id: "d",
            label: "20, 20 and 20 kg",
          },
        ],
        correctOptionId: "b",
        hint: "Mistakes hide close to the limit.",
        explanation:
          "Test just below, on and just above the limit. That shows whether the rule used more than, or at least.",
      },
      {
        id: "it-algorithms-3",
        prompt:
          "A program asks for a password again and again until it is right. Nobody knows how many tries it will take. Which structure fits?",
        options: [
          {
            id: "a",
            label: "A WHILE loop",
          },
          {
            id: "b",
            label: "A single IF",
          },
          {
            id: "c",
            label: "A FOR loop from 1 to 1",
          },
          {
            id: "d",
            label: "A constant",
          },
        ],
        correctOptionId: "a",
        hint: "The number of repeats depends on a condition.",
        explanation:
          "A WHILE loop repeats as long as its condition is true, here while the password is wrong. A FOR loop suits a number of repeats that is known before it starts.",
      },
    ],
  },
  {
    slug: "python",
    number: 8,
    strand: "Programming",
    shortTitle: "Python",
    title: "Turn your steps into a working program",
    description:
      "Read and write short Python programs with variables, decisions and loops, and fix the common mistakes.",
    objective:
      "Trace, write and correct a short Python program that uses input, selection and a loop.",
    minutes: 16,
    topics: [
      "Variables and types",
      "input() and print()",
      "if and else",
      "for and while",
      "Finding errors",
    ],
    keyIdeas: [
      {
        title: "input() always gives text",
        body: "age = input() stores text, even if the user types 15. Use int(input()) for a whole number or float(input()) for a decimal.",
      },
      {
        title: "Indentation is part of the program",
        body: "The lines set in under an if or a loop belong to it. Move a line out and you change what the program does.",
      },
      {
        title: "Three kinds of error",
        body: "A syntax error stops the program from starting. A runtime error stops it part of the way. A logic error lets it finish with the wrong answer.",
      },
    ],
    example: {
      prompt:
        "A shop wants a program that reads how many items a customer buys at $3 each and takes $5 off when the cost is $30 or more.",
      steps: [
        'Read a whole number: items = int(input("How many items? "))',
        "Work out the cost: cost = items * 3",
        "Decide on the discount: if cost >= 30: cost = cost - 5",
        "Show the result: print(cost)",
        "Test on the edge: 9 items cost 27 and stay at 27. 10 items cost 30 and drop to 25.",
      ],
      answer:
        "Four lines do the job. Testing 9 and 10 shows that the discount starts in the right place.",
    },
    questions: [
      {
        id: "it-python-1",
        prompt: 'What does this line print? print("4" + "5")',
        options: [
          {
            id: "a",
            label: "9",
          },
          {
            id: "b",
            label: "45",
          },
          {
            id: "c",
            label: "4 + 5",
          },
          {
            id: "d",
            label: "An error message",
          },
        ],
        correctOptionId: "b",
        hint: "The quotation marks make both values text.",
        explanation:
          "With text, + joins the two pieces, so the output is 45. With the numbers 4 + 5 it would be 9.",
      },
      {
        id: "it-python-2",
        prompt:
          "What does this program print last? for n in range(3): print(n)",
        options: [
          {
            id: "a",
            label: "3",
          },
          {
            id: "b",
            label: "1",
          },
          {
            id: "c",
            label: "0",
          },
          {
            id: "d",
            label: "2",
          },
        ],
        correctOptionId: "d",
        hint: "range(3) starts at 0.",
        explanation:
          "range(3) gives 0, 1 and 2. It stops before 3, so the last number printed is 2.",
      },
      {
        id: "it-python-3",
        prompt:
          "A program should give the average of two marks. It has avg = a + b / 2, and for 60 and 80 it shows 100.0. What is wrong?",
        options: [
          {
            id: "a",
            label: "The division happens first, so it needs (a + b) / 2",
          },
          {
            id: "b",
            label: "Python cannot divide",
          },
          {
            id: "c",
            label: "The marks should be text",
          },
          {
            id: "d",
            label: "print() is misspelled",
          },
        ],
        correctOptionId: "a",
        hint: "Which is worked out first, + or / ?",
        explanation:
          "Division comes before addition, so Python worked out 60 + 40. Brackets fix it: (60 + 80) / 2 is 70. This is a logic error, because the program ran but gave the wrong answer.",
      },
    ],
  },
  {
    slug: "put-it-together",
    number: 9,
    strand: "Putting It Together",
    shortTitle: "Put It Together",
    title: "Solve one real problem from start to finish",
    description:
      "Use documents, data and a small program together, test the result and explain your choices.",
    objective:
      "Plan, test and explain a small information system for a real group of people.",
    minutes: 15,
    topics: [
      "Requirements",
      "Choosing the right tool",
      "Test plans",
      "User guides",
      "Explaining your work",
    ],
    keyIdeas: [
      {
        title: "Write the need before the solution",
        body: "A requirement says what must be true at the end, such as: the secretary can see who has not paid.",
      },
      {
        title: "Give each tool one job",
        body: "A form collects, a database or spreadsheet stores, a query or program works it out and a report explains.",
      },
      {
        title: "If you can explain it, it is yours",
        body: "Be ready to change one part and say what will happen. That shows the understanding a finished file cannot show.",
      },
    ],
    example: {
      prompt:
        "A community group in St David wants to be ready for the hurricane season. It must know how much water, food and bedding is in its store and what to buy.",
      steps: [
        "Write the requirement: the group can see at once every item that is below the amount it wants to keep.",
        "Collect: a form with the item, the quantity and the date counted.",
        'Store and compare: a spreadsheet with Quantity in column B, Wanted in column C and =IF(B2<C2,"Buy","OK") in column D.',
        "Test: a quantity below, equal to and above the wanted amount should give Buy, OK and OK.",
        "Hand over: a one-page guide that says who counts, how often and what to do when it says Buy.",
      ],
      answer:
        "A form, one sheet and a one-page guide meet the need. The count is only as good as its date, so the guide must say how often to do it.",
    },
    questions: [
      {
        id: "it-put-it-together-1",
        prompt: "Which statement is a requirement that you can test?",
        options: [
          {
            id: "a",
            label: "The system should be nice",
          },
          {
            id: "b",
            label: "The system should be modern",
          },
          {
            id: "c",
            label: "The treasurer can list everybody who owes money",
          },
          {
            id: "d",
            label: "The system should use computers",
          },
        ],
        correctOptionId: "c",
        hint: "Which one could you check with a yes or a no?",
        explanation:
          "You can sit the treasurer down and see whether the list appears and is right. The others have no clear test.",
      },
      {
        id: "it-put-it-together-2",
        prompt:
          "A club needs to record 2,000 members, their payments and the events they attend, all linked together. Which tool suits this best?",
        options: [
          {
            id: "a",
            label: "A word processor",
          },
          {
            id: "b",
            label: "A drawing program",
          },
          {
            id: "c",
            label: "A slide show",
          },
          {
            id: "d",
            label: "A database",
          },
        ],
        correctOptionId: "d",
        hint: "Look at the word linked.",
        explanation:
          "A database with related tables keeps each fact once and links members to payments and events.",
      },
      {
        id: "it-put-it-together-3",
        prompt:
          "You finish a project, and a friend's test gives a wrong total. What should you do first?",
        options: [
          {
            id: "a",
            label: "Delete the test",
          },
          {
            id: "b",
            label:
              "Repeat the friend's test and find where the total goes wrong",
          },
          {
            id: "c",
            label: "Type the right total over the formula",
          },
          {
            id: "d",
            label: "Tell people not to enter that value",
          },
        ],
        correctOptionId: "b",
        hint: "You cannot fix what you have not seen.",
        explanation:
          "Repeat the failing case, find the cause, fix it, then run all the tests again. Typing over the formula hides the fault until the numbers change.",
      },
    ],
  },
];
