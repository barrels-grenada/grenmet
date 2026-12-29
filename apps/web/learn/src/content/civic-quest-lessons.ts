import type { Lesson } from "@/content/types";

export const civicQuestLessons: readonly Lesson[] = [
  {
    slug: "family-foundations",
    number: 1,
    strand: "Individual and the Family",
    shortTitle: "Family Foundations",
    title: "Read the forces shaping Caribbean families",
    description:
      "Connect family forms, functions, responsibilities and changing roles to everyday Caribbean life.",
    objective:
      "Explain how families meet needs, socialise members and adapt to economic and social change.",
    minutes: 12,
    topics: [
      "Family functions",
      "Family types and unions",
      "Changing roles",
      "Parenthood",
      "Social issues",
    ],
    keyIdeas: [
      {
        title: "Function is not the same as form",
        body: "Nuclear, extended, single-parent and sibling households describe structure. Socialisation, care and economic support describe what families do.",
      },
      {
        title: "Roles respond to change",
        body: "Employment, technology, education, migration and law can redistribute responsibilities within a household.",
      },
      {
        title: "Social issues have linked causes",
        body: "A strong response traces causes, consequences and realistic support rather than blaming one person or one factor.",
      },
    ],
    example: {
      prompt:
        "A Grenadian household includes a grandmother, two parents and three children. Both parents work shifts, so care, budgeting and chores are shared.",
      steps: [
        "Classify the household by structure: several generations live together, so it is extended.",
        "Separate its functions: care, economic support, socialisation and emotional support are all visible.",
        "Explain the change: paid work and shift schedules require roles to be negotiated across generations.",
      ],
      answer:
        "The family is extended, but its importance lies in how members cooperate to perform several functions.",
    },
    questions: [
      {
        id: "family-1",
        prompt:
          "Which family function is most directly shown when adults teach children accepted behaviour?",
        options: [
          {
            id: "a",
            label: "Procreation",
          },
          {
            id: "b",
            label: "Socialisation",
          },
          {
            id: "c",
            label: "Recreation",
          },
          {
            id: "d",
            label: "Migration",
          },
        ],
        correctOptionId: "b",
        hint: "Think about how norms and values are learned.",
        explanation:
          "Socialisation is the process through which people learn the norms, values and behaviour of society.",
      },
      {
        id: "family-2",
        prompt:
          "Parents, children and a grandparent living in one household form which family type?",
        options: [
          {
            id: "a",
            label: "Nuclear",
          },
          {
            id: "b",
            label: "Single-parent",
          },
          {
            id: "c",
            label: "Extended",
          },
          {
            id: "d",
            label: "Sibling",
          },
        ],
        correctOptionId: "c",
        hint: "More than two generations are present.",
        explanation:
          "An extended family includes relatives beyond parents and their children, such as grandparents.",
      },
      {
        id: "family-3",
        prompt:
          "Which is the strongest explanation for changing household roles?",
        options: [
          {
            id: "a",
            label: "Roles never change",
          },
          {
            id: "b",
            label: "Only age matters",
          },
          {
            id: "c",
            label: "Work, law and technology reshape responsibilities",
          },
          {
            id: "d",
            label: "Every household changes in the same way",
          },
        ],
        correctOptionId: "c",
        hint: "Choose the answer that recognises several social forces.",
        explanation:
          "Family roles can change as employment, legislation, education and technology alter needs and opportunities.",
      },
    ],
  },
  {
    slug: "culture-and-identity",
    number: 2,
    strand: "Individual and the Family",
    shortTitle: "Culture & Identity",
    title: "Trace how Caribbean identity travels and changes",
    description:
      "Explore cultural diversity, heritage, creolisation and the forces that transmit culture.",
    objective:
      "Account for Caribbean cultural diversity and evaluate how heritage is transmitted and transformed.",
    minutes: 13,
    topics: [
      "Cultural diversity",
      "Heritage",
      "Migration",
      "Creolisation",
      "Cultural imperialism",
    ],
    keyIdeas: [
      {
        title: "History produced diversity",
        body: "Indigenous presence, colonisation, African enslavement, indentureship and later migration shaped the region's cultural mix.",
      },
      {
        title: "Culture is transmitted",
        body: "Families, artists, groups, institutions and media carry language, beliefs, music, food and celebrations across generations.",
      },
      {
        title: "Transmission also transforms",
        body: "Exchange, creolisation, commercialisation and global media can preserve, remix or displace cultural forms.",
      },
    ],
    example: {
      prompt:
        "A traditional festival keeps its local storytelling and food but adds online promotion, new musical styles and sponsors.",
      steps: [
        "Identify what is preserved: local memory, food and collective celebration.",
        "Identify the agents: community groups, artists, businesses and digital media.",
        "Evaluate the tension: wider reach can support survival, while commercial pressure can change meaning and ownership.",
      ],
      answer:
        "Cultural heritage can be preserved and transformed at the same time; evaluation requires evidence of both.",
    },
    questions: [
      {
        id: "culture-1",
        prompt:
          "Which historical process brought large numbers of Indian contract labourers to parts of the Caribbean?",
        options: [
          {
            id: "a",
            label: "Indentureship",
          },
          {
            id: "b",
            label: "Industrialisation",
          },
          {
            id: "c",
            label: "Urbanisation",
          },
          {
            id: "d",
            label: "Federalism",
          },
        ],
        correctOptionId: "a",
        hint: "It followed emancipation in several colonies.",
        explanation:
          "Indentureship brought contracted workers from India and elsewhere, adding to Caribbean cultural diversity.",
      },
      {
        id: "culture-2",
        prompt: "Which is an agent of cultural transmission?",
        options: [
          {
            id: "a",
            label: "Family",
          },
          {
            id: "b",
            label: "Latitude",
          },
          {
            id: "c",
            label: "Mortality rate",
          },
          {
            id: "d",
            label: "Tariff",
          },
        ],
        correctOptionId: "a",
        hint: "Who helps pass practices and values to another generation?",
        explanation:
          "Families are major agents through which language, values, customs and beliefs are learned.",
      },
      {
        id: "culture-3",
        prompt: "Creolisation is best understood as",
        options: [
          {
            id: "a",
            label: "the rejection of every foreign influence",
          },
          {
            id: "b",
            label: "the mixing of cultural forms into new expressions",
          },
          {
            id: "c",
            label: "a measure of population density",
          },
          {
            id: "d",
            label: "a type of electoral system",
          },
        ],
        correctOptionId: "b",
        hint: "Think exchange and new cultural forms.",
        explanation:
          "Creolisation describes cultural interaction and mixing that produces distinct new Caribbean forms.",
      },
    ],
  },
  {
    slug: "groups-and-institutions",
    number: 3,
    strand: "Society and Governance",
    shortTitle: "Groups & Institutions",
    title: "Decode how groups organise social life",
    description:
      "Distinguish social groups, institutions, interaction and the rules that hold organisations together.",
    objective:
      "Analyse social groups and institutions, including cooperation, competition, conflict and conformity.",
    minutes: 12,
    topics: [
      "Social groups",
      "Leadership",
      "Institutions",
      "Interaction",
      "Conflict resolution",
    ],
    keyIdeas: [
      {
        title: "Groups have shared patterns",
        body: "A social group has interaction, common interests, expectations and some sense of belonging.",
      },
      {
        title: "Institutions meet lasting needs",
        body: "Family, education, religion, economy and government organise recurring social functions through rules and roles.",
      },
      {
        title: "Interaction has several forms",
        body: "People may cooperate, compete, conform, exchange ideas or manage conflict depending on goals and power.",
      },
    ],
    example: {
      prompt:
        "A youth group must choose one community project. Members disagree between a beach clean-up and a tutoring programme.",
      steps: [
        "Name the conflict: limited time and resources create competing priorities.",
        "Use a fair process: define criteria, hear evidence and ensure members can participate.",
        "Seek cooperation: compare community need, feasibility and impact before deciding.",
      ],
      answer:
        "Conflict can produce a stronger decision when the group uses transparent rules and evidence.",
    },
    questions: [
      {
        id: "groups-1",
        prompt: "Which feature most clearly identifies a social group?",
        options: [
          {
            id: "a",
            label: "People happen to stand near each other",
          },
          {
            id: "b",
            label: "Members interact around shared interests",
          },
          {
            id: "c",
            label: "Every member has the same age",
          },
          {
            id: "d",
            label: "No roles or expectations exist",
          },
        ],
        correctOptionId: "b",
        hint: "Proximity alone does not create a group.",
        explanation:
          "Ongoing interaction, shared interests and expectations distinguish a social group from a crowd.",
      },
      {
        id: "groups-2",
        prompt: "Which is a social institution?",
        options: [
          {
            id: "a",
            label: "Education",
          },
          {
            id: "b",
            label: "A bus queue",
          },
          {
            id: "c",
            label: "A weather event",
          },
          {
            id: "d",
            label: "A compass",
          },
        ],
        correctOptionId: "a",
        hint: "Choose the organised system that meets a recurring social need.",
        explanation:
          "Education is a social institution with established roles, norms and organisations.",
      },
      {
        id: "groups-3",
        prompt: "What is the best first move in resolving a group conflict?",
        options: [
          {
            id: "a",
            label: "Silence the minority",
          },
          {
            id: "b",
            label: "Clarify the issue and hear the parties",
          },
          {
            id: "c",
            label: "Spread the disagreement online",
          },
          {
            id: "d",
            label: "Assume one side is always right",
          },
        ],
        correctOptionId: "b",
        hint: "Resolution begins with a shared understanding of the dispute.",
        explanation:
          "Clarifying the issue and hearing perspectives creates the basis for negotiation or mediation.",
      },
    ],
  },
  {
    slug: "government-and-citizenship",
    number: 4,
    strand: "Society and Governance",
    shortTitle: "Government & Citizenship",
    title: "Make the civic system legible",
    description:
      "Connect constitutions, branches of government, elections, media and citizenship to public decisions.",
    objective:
      "Explain how government works and evaluate the responsibilities of institutions and citizens.",
    minutes: 15,
    topics: [
      "Government systems",
      "Branches of government",
      "Elections",
      "Media literacy",
      "Citizenship",
    ],
    keyIdeas: [
      {
        title: "Power is divided",
        body: "The legislature makes laws, the executive administers policy and the judiciary interprets law and resolves disputes.",
      },
      {
        title: "Elections need more than voting",
        body: "Registration, fair rules, credible administration, informed choices and acceptance of lawful results all matter.",
      },
      {
        title: "Citizenship is active",
        body: "Rights are paired with duties such as obeying law, respecting others, staying informed and participating responsibly.",
      },
    ],
    example: {
      prompt:
        "A viral post claims that a new law has already taken effect, but it names no bill, date or official source.",
      steps: [
        "Separate the claim from evidence: popularity does not establish legal status.",
        "Check an authoritative source such as the Gazette, Parliament or the relevant ministry.",
        "Distinguish a proposal, an enacted law and a policy announcement before sharing.",
      ],
      answer:
        "Responsible participation requires verification, especially when media claims concern law or public power.",
    },
    questions: [
      {
        id: "government-1",
        prompt: "Which branch of government interprets laws?",
        options: [
          {
            id: "a",
            label: "Executive",
          },
          {
            id: "b",
            label: "Judiciary",
          },
          {
            id: "c",
            label: "Legislature",
          },
          {
            id: "d",
            label: "Electorate",
          },
        ],
        correctOptionId: "b",
        hint: "Think courts.",
        explanation:
          "The judiciary interprets and applies law when deciding disputes and cases.",
      },
      {
        id: "government-2",
        prompt:
          "Which source gives the strongest evidence that a law is in force?",
        options: [
          {
            id: "a",
            label: "An anonymous voice note",
          },
          {
            id: "b",
            label: "A popular meme",
          },
          {
            id: "c",
            label: "The official Gazette",
          },
          {
            id: "d",
            label: "A campaign slogan",
          },
        ],
        correctOptionId: "c",
        hint: "Choose the authoritative legal publication.",
        explanation:
          "The official Gazette provides authoritative publication of legislation and legal notices.",
      },
      {
        id: "government-3",
        prompt: "Which action best demonstrates active citizenship?",
        options: [
          {
            id: "a",
            label: "Ignoring community issues",
          },
          {
            id: "b",
            label: "Sharing unverified claims",
          },
          {
            id: "c",
            label: "Joining an informed public consultation",
          },
          {
            id: "d",
            label: "Refusing every civic duty",
          },
        ],
        correctOptionId: "c",
        hint: "Look for informed and constructive participation.",
        explanation:
          "Participating in consultation after becoming informed is a practical form of responsible citizenship.",
      },
    ],
  },
  {
    slug: "population-and-migration",
    number: 5,
    strand: "Development and Use of Resources",
    shortTitle: "Population & Migration",
    title: "Turn population data into public choices",
    description:
      "Read population structure, distribution and migration as evidence for development planning.",
    objective:
      "Interpret population measures and assess causes and consequences of migration in Caribbean societies.",
    minutes: 14,
    topics: [
      "Population structure",
      "Dependency ratio",
      "Distribution",
      "Migration",
      "Data interpretation",
    ],
    keyIdeas: [
      {
        title: "A population has structure",
        body: "Age, sex, occupation, education, income, health and location reveal different development needs.",
      },
      {
        title: "Distribution is uneven",
        body: "Relief, jobs, transport, services, hazards and history influence where people settle.",
      },
      {
        title: "Migration has two directions of effect",
        body: "It may bring remittances and skills while also creating labour gaps, family separation or pressure on destinations.",
      },
    ],
    example: {
      prompt:
        "A parish is losing working-age residents while its older population grows and remittances rise.",
      steps: [
        "Identify the demographic shift: the share of dependants is likely to rise relative to workers.",
        "Balance effects: remittances support households, but services and local labour may come under pressure.",
        "Recommend with evidence: workforce policy, elder care and diaspora links address different parts of the issue.",
      ],
      answer:
        "Migration cannot be labelled simply good or bad; its effects depend on who moves, who remains and what institutions do.",
    },
    questions: [
      {
        id: "population-1",
        prompt: "The dependency ratio compares",
        options: [
          {
            id: "a",
            label: "tourists with residents",
          },
          {
            id: "b",
            label: "dependants with the working-age population",
          },
          {
            id: "c",
            label: "exports with imports",
          },
          {
            id: "d",
            label: "births with land area",
          },
        ],
        correctOptionId: "b",
        hint: "Children and older persons are commonly treated as dependants.",
        explanation:
          "The measure relates younger and older dependants to people of working age.",
      },
      {
        id: "population-2",
        prompt: "Which is a likely pull factor for migration?",
        options: [
          {
            id: "a",
            label: "Political persecution",
          },
          {
            id: "b",
            label: "A destructive hazard",
          },
          {
            id: "c",
            label: "Better employment opportunities",
          },
          {
            id: "d",
            label: "Crop failure",
          },
        ],
        correctOptionId: "c",
        hint: "A pull factor attracts people toward a destination.",
        explanation:
          "Employment prospects can attract migrants, while the other choices are pressures that may push people away.",
      },
      {
        id: "population-3",
        prompt:
          "Marva moves from Grenville to Toronto for work and sends her mother money every month for school fees and house repairs. How does this help Grenada?",
        options: [
          {
            id: "a",
            label: "It brings income from abroad into households",
          },
          {
            id: "b",
            label: "It raises the birth rate",
          },
          {
            id: "c",
            label: "It replaces the skills that left with her",
          },
          {
            id: "d",
            label: "It ends the need to export goods",
          },
        ],
        correctOptionId: "a",
        hint: "Migrants may transfer money to households at home.",
        explanation:
          "Remittances can support family consumption, education and investment, though benefits are not evenly distributed.",
      },
    ],
  },
  {
    slug: "resources-and-sustainability",
    number: 6,
    strand: "Development and Use of Resources",
    shortTitle: "Resources & Sustainability",
    title: "Choose development that can survive its own success",
    description:
      "Connect human and physical resources, production, climate risk and environmental stewardship.",
    objective:
      "Evaluate resource use and propose practical responses that balance development, equity and environmental limits.",
    minutes: 15,
    topics: [
      "Human resources",
      "Natural resources",
      "Production",
      "Climate change",
      "Conservation",
    ],
    keyIdeas: [
      {
        title: "Resources become useful through choices",
        body: "Skills, institutions, capital and technology affect whether natural endowments create lasting public value.",
      },
      {
        title: "Development has trade-offs",
        body: "Jobs and revenue may come with pollution, habitat loss, inequality or exposure to external shocks.",
      },
      {
        title: "Sustainability links scales",
        body: "Household conservation, national policy and regional or international agreements reinforce one another.",
      },
    ],
    example: {
      prompt:
        "A coastal community is considering a large resort beside a wetland that reduces flooding and supports fish nurseries.",
      steps: [
        "List gains and costs: jobs and taxes must be weighed against ecosystem services and hazard exposure.",
        "Identify affected groups: residents, fishers, investors, government and future generations have different interests.",
        "Compare options: redesign, strict safeguards or a different site may preserve more benefits than a simple yes-or-no choice.",
      ],
      answer:
        "Sustainable development protects the resource base on which livelihoods and future choices depend.",
    },
    questions: [
      {
        id: "resources-1",
        prompt: "Which is a renewable energy source?",
        options: [
          {
            id: "a",
            label: "Coal",
          },
          {
            id: "b",
            label: "Diesel",
          },
          {
            id: "c",
            label: "Solar",
          },
          {
            id: "d",
            label: "Natural gas",
          },
        ],
        correctOptionId: "c",
        hint: "It is replenished through a continuing natural process.",
        explanation:
          "Solar energy is renewable because sunlight is naturally replenished.",
      },
      {
        id: "resources-2",
        prompt: "Which response best reflects sustainable development?",
        options: [
          {
            id: "a",
            label: "Maximise output regardless of damage",
          },
          {
            id: "b",
            label: "Meet present needs while protecting future capacity",
          },
          {
            id: "c",
            label: "Prevent every form of economic activity",
          },
          {
            id: "d",
            label: "Treat natural resources as unlimited",
          },
        ],
        correctOptionId: "b",
        hint: "Balance present development with future options.",
        explanation:
          "Sustainable development seeks present well-being without undermining the environmental and social base future generations need.",
      },
      {
        id: "resources-3",
        prompt: "Why can wetland loss increase coastal risk?",
        options: [
          {
            id: "a",
            label: "Wetlands can absorb water and reduce wave energy",
          },
          {
            id: "b",
            label: "Wetlands create all storms",
          },
          {
            id: "c",
            label: "Wetlands prevent every flood",
          },
          {
            id: "d",
            label: "Wetlands eliminate sea-level rise",
          },
        ],
        correctOptionId: "a",
        hint: "Think of the protective service the ecosystem provides.",
        explanation:
          "Wetlands can store floodwater and reduce wave energy, so their loss can remove a layer of natural protection.",
      },
    ],
  },
  {
    slug: "caribbean-development",
    number: 7,
    strand: "Regional Development",
    shortTitle: "Caribbean Development",
    title: "Measure progress without mistaking one number for the whole story",
    description:
      "Use economic and social indicators to assess industries, inequality and development challenges.",
    objective:
      "Compare measures of development and evaluate the forces shaping Caribbean industries and livelihoods.",
    minutes: 14,
    topics: [
      "Development indicators",
      "HDI",
      "Industries",
      "Technology",
      "Development challenges",
    ],
    keyIdeas: [
      {
        title: "GDP is useful but incomplete",
        body: "Production and income indicators do not by themselves show distribution, health, education, security or environmental quality.",
      },
      {
        title: "Industries need systems",
        body: "Investment, markets, infrastructure, policy, technology and skilled people shape industry performance.",
      },
      {
        title: "Small states face concentrated risks",
        body: "Narrow export bases, high import dependence, disasters, debt and limited institutional capacity can magnify external shocks.",
      },
    ],
    example: {
      prompt:
        "Country X records higher GDP per person, but Country Y has longer life expectancy, stronger literacy and wider access to services.",
      steps: [
        "Avoid a one-number verdict: GDP per person measures average output or income, not all dimensions of well-being.",
        "Compare social indicators and distribution alongside economic performance.",
        "Use a composite measure such as HDI carefully, then add country-specific evidence.",
      ],
      answer:
        "A defensible development judgement uses several indicators and explains what each includes and omits.",
    },
    questions: [
      {
        id: "development-1",
        prompt: "Which is a social indicator of development?",
        options: [
          {
            id: "a",
            label: "Literacy rate",
          },
          {
            id: "b",
            label: "Exchange rate only",
          },
          {
            id: "c",
            label: "Export price only",
          },
          {
            id: "d",
            label: "Tariff revenue only",
          },
        ],
        correctOptionId: "a",
        hint: "Look for a measure of people's social conditions.",
        explanation:
          "Literacy rate indicates educational outcomes and is commonly used as a social measure of development.",
      },
      {
        id: "development-2",
        prompt: "Why should GDP per person not be used alone?",
        options: [
          {
            id: "a",
            label: "It measures every aspect of well-being",
          },
          {
            id: "b",
            label: "It does not show distribution or many social outcomes",
          },
          {
            id: "c",
            label: "It is always equal in every country",
          },
          {
            id: "d",
            label: "It contains no economic information",
          },
        ],
        correctOptionId: "b",
        hint: "An average can hide who benefits.",
        explanation:
          "GDP per person is economically useful, but averages can conceal inequality and omit health, education and environmental conditions.",
      },
      {
        id: "development-3",
        prompt:
          "Which combination most directly supports industrial development?",
        options: [
          {
            id: "a",
            label: "Markets, infrastructure, skills and policy",
          },
          {
            id: "b",
            label: "Rumour, isolation and uncertainty",
          },
          {
            id: "c",
            label: "One resource with no transport",
          },
          {
            id: "d",
            label: "Technology without trained people",
          },
        ],
        correctOptionId: "a",
        hint: "Industries depend on several connected inputs.",
        explanation:
          "Markets, infrastructure, human capability and a workable policy environment reinforce one another.",
      },
    ],
  },
  {
    slug: "regional-integration",
    number: 8,
    strand: "Regional Development",
    shortTitle: "Regional Integration",
    title: "Build the case for a Caribbean working together",
    description:
      "Follow the region's integration journey, institutions, benefits, obstacles and shared opportunities.",
    objective:
      "Assess Caribbean integration efforts and propose strategies that respond to real regional constraints.",
    minutes: 15,
    topics: [
      "Caribbean geography",
      "CARIFTA and CARICOM",
      "OECS and CSME",
      "Benefits and obstacles",
      "Regional identity",
    ],
    keyIdeas: [
      {
        title: "Integration has levels",
        body: "Cooperation may involve shared services, trade rules, movement, institutions, policy coordination or deeper political arrangements.",
      },
      {
        title: "Small states can pool capacity",
        body: "Joint institutions and markets can spread costs, improve bargaining power and support services no state could easily sustain alone.",
      },
      {
        title: "Benefits are not automatic",
        body: "Geography, unequal size, implementation gaps, national interests and public distrust can slow agreed regional action.",
      },
    ],
    example: {
      prompt:
        "Several Caribbean states agree on a shared policy, but national implementation is slow and citizens cannot see the practical benefit.",
      steps: [
        "Separate agreement from delivery: signing a regional decision does not implement it domestically.",
        "Identify constraints: law, staffing, finance, political incentives and communication may differ by country.",
        "Propose a route: publish milestones, assign national owners and demonstrate one visible cross-border benefit.",
      ],
      answer:
        "Regional integration succeeds when institutions convert agreements into trusted, usable outcomes.",
    },
    questions: [
      {
        id: "integration-1",
        prompt:
          "Which organisation includes Grenada and other Eastern Caribbean states?",
        options: [
          {
            id: "a",
            label: "OECS",
          },
          {
            id: "b",
            label: "NATO",
          },
          {
            id: "c",
            label: "ASEAN",
          },
          {
            id: "d",
            label: "NAFTA",
          },
        ],
        correctOptionId: "a",
        hint: "Its name refers to the Organisation of Eastern Caribbean States.",
        explanation:
          "Grenada is a member of the OECS, which supports cooperation and integration among Eastern Caribbean states.",
      },
      {
        id: "integration-2",
        prompt: "Which is a potential benefit of regional integration?",
        options: [
          {
            id: "a",
            label: "Smaller combined markets",
          },
          {
            id: "b",
            label: "Shared services and stronger bargaining power",
          },
          {
            id: "c",
            label: "Guaranteed end to all disputes",
          },
          {
            id: "d",
            label: "Removal of every national institution",
          },
        ],
        correctOptionId: "b",
        hint: "Pooling can increase capacity and negotiating weight.",
        explanation:
          "Regional arrangements can support shared institutions, larger effective markets and more bargaining power.",
      },
      {
        id: "integration-3",
        prompt:
          "Which is most likely to hinder implementation of regional agreements?",
        options: [
          {
            id: "a",
            label: "Clear national responsibility",
          },
          {
            id: "b",
            label: "Published progress measures",
          },
          {
            id: "c",
            label: "Conflicting national priorities",
          },
          {
            id: "d",
            label: "Consistent public information",
          },
        ],
        correctOptionId: "c",
        hint: "Look for the factor that pulls states away from a shared commitment.",
        explanation:
          "Conflicting national priorities can delay domestic action even after a regional decision is made.",
      },
    ],
  },
  {
    slug: "research-and-sba",
    number: 9,
    strand: "Social Enquiry",
    shortTitle: "Research & SBA",
    title: "Turn a community question into defensible evidence",
    description:
      "Move from a focused problem through ethical data collection to findings and workable recommendations.",
    objective:
      "Design and communicate a small social investigation using appropriate methods, evidence and ethical safeguards.",
    minutes: 16,
    topics: [
      "Research problem",
      "Methods and sampling",
      "Research ethics",
      "Data presentation",
      "Findings and recommendations",
    ],
    keyIdeas: [
      {
        title: "A good question is bounded",
        body: "Name the issue, population and place. Keep the project small enough to investigate: one or two variables are usually enough.",
      },
      {
        title: "Method must fit the question",
        body: "Questionnaires, interviews, observations and documents reveal different kinds of evidence and have different limitations.",
      },
      {
        title: "Recommendations must follow findings",
        body: "Charts are not decoration. Interpret the data, state what it supports and recommend actions connected to that evidence.",
      },
    ],
    example: {
      prompt:
        "A class wants to investigate whether transport delays affect punctuality among Form 5 students at one school.",
      steps: [
        "Bound the question: specify the students, school, period and the two variables - delay and punctuality.",
        "Choose a method and sample: an anonymous questionnaire plus attendance records can combine reported experience and documentary evidence.",
        "Plan ethics and analysis: obtain approval, minimise identifiers, secure responses and link tables or charts directly to findings.",
      ],
      answer:
        "A credible SBA aligns the question, method, sample, evidence, findings and recommendation as one chain.",
    },
    questions: [
      {
        id: "research-1",
        prompt: "Which research question is most appropriately focused?",
        options: [
          {
            id: "a",
            label: "Why is society bad?",
          },
          {
            id: "b",
            label:
              "How does bus delay affect punctuality among Form 5 students at School X?",
          },
          {
            id: "c",
            label: "What does everyone think about everything?",
          },
          {
            id: "d",
            label: "Is education important?",
          },
        ],
        correctOptionId: "b",
        hint: "Look for an issue, relationship, population and place.",
        explanation:
          "The question identifies two variables, a target group and a defined setting.",
      },
      {
        id: "research-2",
        prompt: "Which action best protects research participants?",
        options: [
          {
            id: "a",
            label: "Publish names beside answers",
          },
          {
            id: "b",
            label: "Collect unrelated private details",
          },
          {
            id: "c",
            label: "Remove identifiers and store responses securely",
          },
          {
            id: "d",
            label: "Share raw responses publicly",
          },
        ],
        correctOptionId: "c",
        hint: "Reduce the chance that a response can be linked to a person.",
        explanation:
          "Data minimisation, de-identification and secure storage reduce privacy risk.",
      },
      {
        id: "research-3",
        prompt: "A strong recommendation should be based mainly on",
        options: [
          {
            id: "a",
            label: "the research findings",
          },
          {
            id: "b",
            label: "the researcher's favourite answer",
          },
          {
            id: "c",
            label: "an unrelated social-media post",
          },
          {
            id: "d",
            label: "a chart title alone",
          },
        ],
        correctOptionId: "a",
        hint: "Keep the evidence chain intact.",
        explanation:
          "Recommendations should respond to the evidence and findings produced by the investigation.",
      },
    ],
  },
];
