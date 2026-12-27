import type { Lesson } from "@/content/types";

export const mathLabLessons: readonly Lesson[] = [
  {
    slug: "number-sense",
    number: 1,
    strand: "Number Theory and Computation",
    shortTitle: "Number Sense",
    title: "Know what kind of number you are dealing with",
    description:
      "Classify real numbers, recognise useful number properties and choose efficient calculations.",
    objective:
      "Distinguish number sets and use factors, multiples and number properties to solve problems.",
    minutes: 12,
    topics: [
      "Number sets",
      "Fractions, decimals and percentages",
      "HCF and LCM",
      "Ratio and proportion",
      "Sequences",
      "Approximation",
    ],
    keyIdeas: [
      {
        title: "The real-number map",
        body: "Natural numbers sit inside whole numbers, which sit inside integers, rational numbers and finally the real numbers.",
      },
      {
        title: "Rational means expressible as a fraction",
        body: "Every terminating or recurring decimal is rational. Non-terminating, non-recurring decimals such as √2 are irrational.",
      },
      {
        title: "Prime factors reveal structure",
        body: "A prime-factor tree makes the HCF, LCM, square roots and divisibility easier to see.",
      },
    ],
    example: {
      prompt: "Find the HCF and LCM of 24 and 36.",
      steps: [
        "Write prime factors: 24 = 2³ × 3 and 36 = 2² × 3².",
        "For the HCF, take the lowest power of every shared prime: 2² × 3.",
        "For the LCM, take the highest power of every prime present: 2³ × 3².",
      ],
      answer: "HCF = 12 and LCM = 72.",
    },
    questions: [
      {
        id: "number-1",
        prompt: "Which is the smallest number set that contains -7?",
        options: [
          {
            id: "a",
            label: "Natural numbers",
          },
          {
            id: "b",
            label: "Whole numbers",
          },
          {
            id: "c",
            label: "Integers",
          },
          {
            id: "d",
            label: "Irrational numbers",
          },
        ],
        correctOptionId: "c",
        hint: "Natural and whole numbers do not include negative values.",
        explanation:
          "-7 is an integer. It is also rational and real, but integer is the smallest listed set containing it.",
      },
      {
        id: "number-2",
        prompt: "Which number is irrational?",
        options: [
          {
            id: "a",
            label: "0.272727…",
          },
          {
            id: "b",
            label: "√8",
          },
          {
            id: "c",
            label: "-3/5",
          },
          {
            id: "d",
            label: "1.25",
          },
        ],
        correctOptionId: "b",
        hint: "Terminating and recurring decimals can be written as fractions.",
        explanation:
          "√8 = 2√2 is non-terminating and non-recurring, so it is irrational.",
      },
      {
        id: "number-3",
        prompt: "What is the LCM of 8 and 12?",
        options: [
          {
            id: "a",
            label: "4",
          },
          {
            id: "b",
            label: "16",
          },
          {
            id: "c",
            label: "20",
          },
          {
            id: "d",
            label: "24",
          },
        ],
        correctOptionId: "d",
        hint: "List multiples until the first shared value appears.",
        explanation:
          "Multiples of 8 are 8, 16, 24… and multiples of 12 are 12, 24… The first shared multiple is 24.",
      },
    ],
  },
  {
    slug: "consumer-arithmetic",
    number: 2,
    strand: "Consumer Arithmetic",
    shortTitle: "Money Maths",
    title: "Make every dollar tell the truth",
    description:
      "Work confidently with discounts, profit, interest, exchange rates and everyday transactions.",
    objective:
      "Use percentages and rates to model normal business and personal finance decisions.",
    minutes: 14,
    topics: [
      "Profit and loss",
      "Discounts",
      "Hire purchase",
      "Simple and compound interest",
      "Depreciation",
      "Exchange rates",
    ],
    keyIdeas: [
      {
        title: "Name the base amount",
        body: "A percentage is always a percentage of something. Identify that original or principal amount before calculating.",
      },
      {
        title: "A multiplier is faster",
        body: "After a 15% discount, 85% remains. Multiply by 0.85 rather than subtracting in two separate calculations.",
      },
      {
        title: "Track the time unit",
        body: "Interest rates are usually annual. Convert months to years before using I = PRT.",
      },
    ],
    example: {
      prompt:
        "A tablet marked EC$800 is discounted by 15%. Find the sale price.",
      steps: [
        "The customer pays 100% - 15% = 85% of the marked price.",
        "Convert 85% to the multiplier 0.85.",
        "Calculate 800 × 0.85.",
      ],
      answer: "The sale price is EC$680.",
    },
    questions: [
      {
        id: "consumer-1",
        prompt:
          "A backpack marked EC$240 is discounted by 15%. What is the sale price?",
        options: [
          {
            id: "a",
            label: "EC$204",
          },
          {
            id: "b",
            label: "EC$210",
          },
          {
            id: "c",
            label: "EC$216",
          },
          {
            id: "d",
            label: "EC$225",
          },
        ],
        correctOptionId: "a",
        hint: "After a 15% discount, 85% of the marked price remains.",
        explanation: "240 × 0.85 = 204, so the sale price is EC$204.",
      },
      {
        id: "consumer-2",
        prompt:
          "An item costing EC$160 is marked up by 25%. What is its marked price?",
        options: [
          {
            id: "a",
            label: "EC$185",
          },
          {
            id: "b",
            label: "EC$190",
          },
          {
            id: "c",
            label: "EC$200",
          },
          {
            id: "d",
            label: "EC$210",
          },
        ],
        correctOptionId: "c",
        hint: "A 25% increase means multiplying the cost by 1.25.",
        explanation: "160 × 1.25 = 200, so the marked price is EC$200.",
      },
      {
        id: "consumer-3",
        prompt:
          "Find the simple interest on EC$5,000 at 6% per year for 2 years.",
        options: [
          {
            id: "a",
            label: "EC$300",
          },
          {
            id: "b",
            label: "EC$600",
          },
          {
            id: "c",
            label: "EC$5,600",
          },
          {
            id: "d",
            label: "EC$6,000",
          },
        ],
        correctOptionId: "b",
        hint: "Use I = PRT. The question asks for interest, not the final amount.",
        explanation: "I = 5,000 × 0.06 × 2 = EC$600.",
      },
    ],
  },
  {
    slug: "sets",
    number: 3,
    strand: "Sets",
    shortTitle: "Sets",
    title: "Sort information without double-counting",
    description:
      "Use set language and Venn diagrams to organise overlapping groups and solve counting problems.",
    objective:
      "Represent sets, describe their relationships and use Venn diagrams in real-world problems.",
    minutes: 11,
    topics: [
      "Set notation",
      "Subsets",
      "Union and intersection",
      "Complements",
      "Two-set Venn diagrams",
      "Three-set problems",
    ],
    keyIdeas: [
      {
        title: "Intersection means both",
        body: "A ∩ B contains elements shared by A and B. Put this overlap into a Venn diagram first.",
      },
      {
        title: "Union means at least one",
        body: "A ∪ B contains everything in A or B, including the intersection only once.",
      },
      {
        title: "The complement sits outside",
        body: "A′ contains every element in the universal set that is not in A.",
      },
    ],
    example: {
      prompt:
        "In a class of 40, 25 study Music, 18 study Spanish and 10 study both. How many study neither?",
      steps: [
        "Start with the overlap: 10 students study both.",
        "Use n(M ∪ S) = n(M) + n(S) - n(M ∩ S).",
        "At least one = 25 + 18 - 10 = 33. Subtract from the class total.",
      ],
      answer: "40 - 33 = 7 students study neither subject.",
    },
    questions: [
      {
        id: "sets-1",
        prompt: "A = {1, 2, 3, 4} and B = {3, 4, 5}. What is A ∩ B?",
        options: [
          {
            id: "a",
            label: "{1, 2}",
          },
          {
            id: "b",
            label: "{3, 4}",
          },
          {
            id: "c",
            label: "{1, 2, 5}",
          },
          {
            id: "d",
            label: "{1, 2, 3, 4, 5}",
          },
        ],
        correctOptionId: "b",
        hint: "The intersection contains only elements found in both sets.",
        explanation: "3 and 4 are the elements shared by A and B.",
      },
      {
        id: "sets-2",
        prompt: "If n(U) = 60 and n(A) = 35, what is n(A′)?",
        options: [
          {
            id: "a",
            label: "25",
          },
          {
            id: "b",
            label: "35",
          },
          {
            id: "c",
            label: "60",
          },
          {
            id: "d",
            label: "95",
          },
        ],
        correctOptionId: "a",
        hint: "The set and its complement make up the universal set.",
        explanation: "n(A′) = 60 - 35 = 25.",
      },
      {
        id: "sets-3",
        prompt:
          "In a Venn diagram, 16 elements are in A only and 7 are in both A and B. What is n(A)?",
        options: [
          {
            id: "a",
            label: "9",
          },
          {
            id: "b",
            label: "16",
          },
          {
            id: "c",
            label: "23",
          },
          {
            id: "d",
            label: "30",
          },
        ],
        correctOptionId: "c",
        hint: "Set A includes its exclusive region and the overlap.",
        explanation: "n(A) = 16 + 7 = 23.",
      },
    ],
  },
  {
    slug: "measurement",
    number: 4,
    strand: "Measurement",
    shortTitle: "Measurement",
    title: "Turn dimensions into useful quantities",
    description:
      "Choose units, calculate perimeter, area and volume, and reason about scale and accuracy.",
    objective:
      "Quantify geometrical objects and use measurements to solve practical problems.",
    minutes: 14,
    topics: [
      "SI units",
      "Perimeter and arc length",
      "Area and sectors",
      "Surface area",
      "Volume",
      "Scale and error",
    ],
    keyIdeas: [
      {
        title: "Units reveal the quantity",
        body: "Length uses units, area uses square units and volume uses cubic units. Write the correct unit at every step.",
      },
      {
        title: "A formula is a model",
        body: "Sketch and label the shape, then choose the formula whose dimensions match the information given.",
      },
      {
        title: "Scale compares like lengths",
        body: "A scale of 1:50 means one unit on the drawing represents 50 of the same unit in reality.",
      },
    ],
    example: {
      prompt: "Find the area of a circle with radius 7 cm. Use π = 22/7.",
      steps: [
        "Use A = πr².",
        "Substitute r = 7: A = (22/7) × 7².",
        "Cancel one factor of 7, then calculate 22 × 7.",
      ],
      answer: "The area is 154 cm².",
    },
    questions: [
      {
        id: "measurement-1",
        prompt: "What is the perimeter of a rectangle measuring 8 cm by 5 cm?",
        options: [
          {
            id: "a",
            label: "13 cm",
          },
          {
            id: "b",
            label: "26 cm",
          },
          {
            id: "c",
            label: "40 cm",
          },
          {
            id: "d",
            label: "80 cm",
          },
        ],
        correctOptionId: "b",
        hint: "A rectangle has two lengths and two widths.",
        explanation: "Perimeter = 2(8 + 5) = 26 cm.",
      },
      {
        id: "measurement-2",
        prompt:
          "A cylinder has radius 3 cm and height 10 cm. What is its volume?",
        options: [
          {
            id: "a",
            label: "30π cm³",
          },
          {
            id: "b",
            label: "60π cm³",
          },
          {
            id: "c",
            label: "90π cm³",
          },
          {
            id: "d",
            label: "180π cm³",
          },
        ],
        correctOptionId: "c",
        hint: "Use V = πr²h.",
        explanation: "V = π × 3² × 10 = 90π cm³.",
      },
      {
        id: "measurement-3",
        prompt:
          "On a 1:50 scale drawing, a wall is 8 cm long. What is the real length?",
        options: [
          {
            id: "a",
            label: "0.4 m",
          },
          {
            id: "b",
            label: "4 m",
          },
          {
            id: "c",
            label: "40 m",
          },
          {
            id: "d",
            label: "400 m",
          },
        ],
        correctOptionId: "b",
        hint: "Multiply the drawing length by 50, then convert centimetres to metres.",
        explanation: "8 × 50 = 400 cm = 4 m.",
      },
    ],
  },
  {
    slug: "statistics",
    number: 5,
    strand: "Statistics",
    shortTitle: "Statistics",
    title: "Read the story inside the data",
    description:
      "Summarise data, select appropriate measures and make careful probability statements.",
    objective:
      "Collect, represent, analyse and interpret data while recognising uncertainty and bias.",
    minutes: 13,
    topics: [
      "Samples and variables",
      "Frequency tables",
      "Statistical diagrams",
      "Central tendency",
      "Spread",
      "Probability",
    ],
    keyIdeas: [
      {
        title: "Centre and spread answer different questions",
        body: "The mean, median and mode describe a typical value. Range, quartiles and standard deviation describe variation.",
      },
      {
        title: "Outliers can move the mean",
        body: "The median is often a better centre for skewed data because extreme values do not pull it as strongly.",
      },
      {
        title: "Probability stays between 0 and 1",
        body: "For equally likely outcomes, probability is favourable outcomes divided by total outcomes.",
      },
    ],
    example: {
      prompt: "Find the mean and range of 4, 6, 8 and 12.",
      steps: [
        "Add the values: 4 + 6 + 8 + 12 = 30.",
        "Divide by the four observations: 30 ÷ 4 = 7.5.",
        "Subtract the lowest value from the highest: 12 - 4.",
      ],
      answer: "Mean = 7.5 and range = 8.",
    },
    questions: [
      {
        id: "statistics-1",
        prompt: "What is the median of 2, 3, 7, 9 and 20?",
        options: [
          {
            id: "a",
            label: "3",
          },
          {
            id: "b",
            label: "7",
          },
          {
            id: "c",
            label: "8.2",
          },
          {
            id: "d",
            label: "9",
          },
        ],
        correctOptionId: "b",
        hint: "The values are already ordered. Choose the middle observation.",
        explanation: "The third of five ordered values is 7.",
      },
      {
        id: "statistics-2",
        prompt: "A fair six-sided die is rolled. What is P(even number)?",
        options: [
          {
            id: "a",
            label: "1/6",
          },
          {
            id: "b",
            label: "1/3",
          },
          {
            id: "c",
            label: "1/2",
          },
          {
            id: "d",
            label: "2/3",
          },
        ],
        correctOptionId: "c",
        hint: "Count 2, 4 and 6 as favourable outcomes.",
        explanation:
          "There are 3 even outcomes out of 6, so P(even) = 3/6 = 1/2.",
      },
      {
        id: "statistics-3",
        prompt: "What is the range of 13, 4, 10 and 19?",
        options: [
          {
            id: "a",
            label: "6",
          },
          {
            id: "b",
            label: "9",
          },
          {
            id: "c",
            label: "15",
          },
          {
            id: "d",
            label: "23",
          },
        ],
        correctOptionId: "c",
        hint: "Range = maximum - minimum.",
        explanation: "19 - 4 = 15.",
      },
    ],
  },
  {
    slug: "algebra",
    number: 6,
    strand: "Algebra",
    shortTitle: "Algebra",
    title: "Use symbols to expose the structure",
    description:
      "Translate situations into expressions, manipulate them correctly and solve equations.",
    objective:
      "Use algebra as a precise language for relationships and problem solving.",
    minutes: 15,
    topics: [
      "Expressions",
      "Substitution",
      "Indices",
      "Linear equations",
      "Simultaneous equations",
      "Quadratics and variation",
    ],
    keyIdeas: [
      {
        title: "An equation is a balance",
        body: "Whatever operation you perform on one side must also be performed on the other.",
      },
      {
        title: "Like terms share the same variable part",
        body: "3x and -5x combine. 3x and 3x² do not because their powers differ.",
      },
      {
        title: "Factorising reverses expansion",
        body: "To factor x² + 5x + 6, find two numbers whose product is 6 and sum is 5.",
      },
    ],
    example: {
      prompt: "Solve 4x - 7 = 21.",
      steps: [
        "Add 7 to both sides: 4x = 28.",
        "Divide both sides by 4.",
        "Check by substituting: 4(7) - 7 = 21.",
      ],
      answer: "x = 7.",
    },
    questions: [
      {
        id: "algebra-1",
        prompt: "Solve 3x + 5 = 20.",
        options: [
          {
            id: "a",
            label: "x = 3",
          },
          {
            id: "b",
            label: "x = 5",
          },
          {
            id: "c",
            label: "x = 8",
          },
          {
            id: "d",
            label: "x = 15",
          },
        ],
        correctOptionId: "b",
        hint: "Subtract 5 first, then divide by 3.",
        explanation: "3x = 15, so x = 5.",
      },
      {
        id: "algebra-2",
        prompt: "Which factorisation is correct for x² + 5x + 6?",
        options: [
          {
            id: "a",
            label: "(x + 1)(x + 6)",
          },
          {
            id: "b",
            label: "(x - 2)(x - 3)",
          },
          {
            id: "c",
            label: "(x + 2)(x + 3)",
          },
          {
            id: "d",
            label: "(x - 1)(x - 6)",
          },
        ],
        correctOptionId: "c",
        hint: "Find two numbers with product 6 and sum 5.",
        explanation:
          "2 × 3 = 6 and 2 + 3 = 5, so the factors are (x + 2)(x + 3).",
      },
      {
        id: "algebra-3",
        prompt: "Solve 2x + y = 11 and x - y = 1.",
        options: [
          {
            id: "a",
            label: "x = 3, y = 5",
          },
          {
            id: "b",
            label: "x = 4, y = 3",
          },
          {
            id: "c",
            label: "x = 5, y = 1",
          },
          {
            id: "d",
            label: "x = 6, y = -1",
          },
        ],
        correctOptionId: "b",
        hint: "Add the equations to eliminate y.",
        explanation:
          "Adding gives 3x = 12, so x = 4. Then 4 - y = 1, so y = 3.",
      },
    ],
  },
  {
    slug: "functions-and-graphs",
    number: 7,
    strand: "Relations, Functions and Graphs",
    shortTitle: "Functions",
    title: "See how one quantity changes another",
    description:
      "Move between equations, tables and graphs to understand mathematical relationships.",
    objective:
      "Represent and interpret relations, functions, straight lines and non-linear graphs.",
    minutes: 15,
    topics: [
      "Relations and functions",
      "Function notation",
      "Gradient and intercept",
      "Straight-line graphs",
      "Inverse functions",
      "Quadratic and other graphs",
    ],
    keyIdeas: [
      {
        title: "A function is an input-output rule",
        body: "For each allowed input, a function produces exactly one output.",
      },
      {
        title: "Gradient measures rate of change",
        body: "For two points, gradient = change in y divided by change in x.",
      },
      {
        title: "y = mx + c reveals the line",
        body: "m is the gradient and c is the y-intercept, where the line crosses the vertical axis.",
      },
    ],
    example: {
      prompt: "Find the equation of the line through (1, 3) and (5, 11).",
      steps: [
        "Find the gradient: m = (11 - 3) ÷ (5 - 1) = 2.",
        "Use y = mx + c and substitute (1, 3): 3 = 2(1) + c.",
        "Solve for c: c = 1.",
      ],
      answer: "The equation is y = 2x + 1.",
    },
    questions: [
      {
        id: "functions-1",
        prompt: "If f(x) = 4x - 7, what is f(5)?",
        options: [
          {
            id: "a",
            label: "2",
          },
          {
            id: "b",
            label: "6",
          },
          {
            id: "c",
            label: "13",
          },
          {
            id: "d",
            label: "27",
          },
        ],
        correctOptionId: "c",
        hint: "Replace x with 5 before applying the operations.",
        explanation: "f(5) = 4(5) - 7 = 13.",
      },
      {
        id: "functions-2",
        prompt: "What is the gradient of the line through (1, 2) and (5, 10)?",
        options: [
          {
            id: "a",
            label: "1/2",
          },
          {
            id: "b",
            label: "2",
          },
          {
            id: "c",
            label: "4",
          },
          {
            id: "d",
            label: "8",
          },
        ],
        correctOptionId: "b",
        hint: "Calculate (10 - 2) ÷ (5 - 1).",
        explanation: "The gradient is 8 ÷ 4 = 2.",
      },
      {
        id: "functions-3",
        prompt: "Which equation has gradient -3 and y-intercept 4?",
        options: [
          {
            id: "a",
            label: "y = 4x - 3",
          },
          {
            id: "b",
            label: "y = -3x + 4",
          },
          {
            id: "c",
            label: "y = 3x + 4",
          },
          {
            id: "d",
            label: "y = -4x + 3",
          },
        ],
        correctOptionId: "b",
        hint: "Compare with y = mx + c.",
        explanation: "In y = -3x + 4, m = -3 and c = 4.",
      },
    ],
  },
  {
    slug: "geometry-and-trigonometry",
    number: 8,
    strand: "Geometry and Trigonometry",
    shortTitle: "Geometry",
    title: "Reason about shape, space and direction",
    description:
      "Use geometric properties and trigonometry to solve authentic spatial problems.",
    objective:
      "Apply angle, circle, transformation and trigonometric relationships with clear justification.",
    minutes: 16,
    topics: [
      "Angles and polygons",
      "Congruence and similarity",
      "Circle theorems",
      "Transformations",
      "Pythagoras",
      "Trigonometry and bearings",
    ],
    keyIdeas: [
      {
        title: "Draw before you calculate",
        body: "A labelled diagram exposes right angles, known sides and which relationship applies.",
      },
      {
        title: "Pythagoras is for right triangles",
        body: "The square of the hypotenuse equals the sum of the squares of the other two sides.",
      },
      {
        title: "SOH-CAH-TOA selects a ratio",
        body: "Relative to the chosen angle: sine uses opposite/hypotenuse, cosine adjacent/hypotenuse and tangent opposite/adjacent.",
      },
    ],
    example: {
      prompt:
        "A right triangle has shorter sides 6 cm and 8 cm. Find the hypotenuse.",
      steps: [
        "Use c² = a² + b² because the unknown is the hypotenuse.",
        "c² = 6² + 8² = 36 + 64 = 100.",
        "Take the positive square root because a length is positive.",
      ],
      answer: "c = 10 cm.",
    },
    questions: [
      {
        id: "geometry-1",
        prompt:
          "Relative to angle θ in a right triangle, which ratio is opposite ÷ adjacent?",
        options: [
          {
            id: "a",
            label: "sin θ",
          },
          {
            id: "b",
            label: "cos θ",
          },
          {
            id: "c",
            label: "tan θ",
          },
          {
            id: "d",
            label: "1 ÷ sin θ",
          },
        ],
        correctOptionId: "c",
        hint: "Use SOH-CAH-TOA.",
        explanation: "TOA means tan θ = opposite ÷ adjacent.",
      },
      {
        id: "geometry-2",
        prompt:
          "In a triangle, a = 5 opposite 30°, and b is opposite 90°. Find b.",
        options: [
          {
            id: "a",
            label: "2.5",
          },
          {
            id: "b",
            label: "5",
          },
          {
            id: "c",
            label: "5√2",
          },
          {
            id: "d",
            label: "10",
          },
        ],
        correctOptionId: "d",
        hint: "Use a/sin A = b/sin B.",
        explanation: "5/sin 30° = b/sin 90°, so 5/0.5 = b/1 and b = 10.",
      },
      {
        id: "geometry-3",
        prompt: "What is the three-figure bearing for due east?",
        options: [
          {
            id: "a",
            label: "000°",
          },
          {
            id: "b",
            label: "045°",
          },
          {
            id: "c",
            label: "090°",
          },
          {
            id: "d",
            label: "180°",
          },
        ],
        correctOptionId: "c",
        hint: "Bearings are measured clockwise from north.",
        explanation: "A quarter-turn clockwise from north points east: 090°.",
      },
    ],
  },
  {
    slug: "vectors-and-matrices",
    number: 9,
    strand: "Vectors and Matrices",
    shortTitle: "Vectors",
    title: "Represent movement and transformations",
    description:
      "Use vectors and matrices to model displacement, combine information and transform the plane.",
    objective:
      "Perform vector and matrix operations and apply them to geometry and real-world problems.",
    minutes: 15,
    topics: [
      "Vector notation",
      "Magnitude and direction",
      "Vector geometry",
      "Matrix operations",
      "Determinants and inverses",
      "Transformation matrices",
    ],
    keyIdeas: [
      {
        title: "A vector has size and direction",
        body: "Subtract starting coordinates from ending coordinates to find a displacement vector.",
      },
      {
        title: "Order matters in matrices",
        body: "Matrix multiplication is generally not commutative: AB does not usually equal BA.",
      },
      {
        title: "The determinant tests invertibility",
        body: "For a 2 × 2 matrix, det = ad - bc. A zero determinant means the matrix has no multiplicative inverse.",
      },
    ],
    example: {
      prompt: "Find the vector from A(2, 1) to B(7, 4).",
      steps: [
        "Subtract the starting x-coordinate from the ending x-coordinate: 7 - 2 = 5.",
        "Subtract the starting y-coordinate from the ending y-coordinate: 4 - 1 = 3.",
        "Write the horizontal and vertical changes as a column vector or ordered pair.",
      ],
      answer: "AB = (5, 3).",
    },
    questions: [
      {
        id: "vectors-1",
        prompt: "What is the magnitude of the vector (3, 4)?",
        options: [
          {
            id: "a",
            label: "3",
          },
          {
            id: "b",
            label: "4",
          },
          {
            id: "c",
            label: "5",
          },
          {
            id: "d",
            label: "7",
          },
        ],
        correctOptionId: "c",
        hint: "Use √(x² + y²).",
        explanation: "√(3² + 4²) = √25 = 5.",
      },
      {
        id: "vectors-2",
        prompt: "Add the matrices [[1, 2], [3, 4]] and [[2, 0], [-1, 5]].",
        options: [
          {
            id: "a",
            label: "[[3, 2], [2, 9]]",
          },
          {
            id: "b",
            label: "[[2, 0], [-3, 20]]",
          },
          {
            id: "c",
            label: "[[3, 0], [-3, 9]]",
          },
          {
            id: "d",
            label: "[[1, 2], [-1, 5]]",
          },
        ],
        correctOptionId: "a",
        hint: "Add entries in the same position.",
        explanation:
          "Entry-wise addition gives [[1 + 2, 2 + 0], [3 - 1, 4 + 5]] = [[3, 2], [2, 9]].",
      },
      {
        id: "vectors-3",
        prompt: "What is the determinant of [[4, 1], [2, 3]]?",
        options: [
          {
            id: "a",
            label: "5",
          },
          {
            id: "b",
            label: "10",
          },
          {
            id: "c",
            label: "12",
          },
          {
            id: "d",
            label: "14",
          },
        ],
        correctOptionId: "b",
        hint: "For [[a, b], [c, d]], calculate ad - bc.",
        explanation: "det = (4 × 3) - (1 × 2) = 12 - 2 = 10.",
      },
    ],
  },
];
