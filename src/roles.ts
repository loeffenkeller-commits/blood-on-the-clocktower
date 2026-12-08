// Character data for the three base scripts.
// Single source of truth: the Worker serves this to the browser at /api/data.

export type Team = "townsfolk" | "outsider" | "minion" | "demon";
export type ScriptId = "tb" | "bmr" | "snv";

/** What a character chooses when it acts (at night, unless `day`). */
export interface ActSpec {
  min: number;
  max: number;
  when: "first" | "other" | "both";
  self?: boolean;                 // may choose themselves
  target?: "any" | "alive" | "dead";
  char?: "any" | "good" | "notinplay";
  optional?: boolean;             // may decline
  once?: boolean;                 // once per game
  prompt: string;                 // shown to the player
}

export interface RoleDef {
  name: string;
  team: Team;
  script: ScriptId;
  icon: string;
  ability: string;
  tip: string;                    // a short beginner hint
  first?: string;                 // Storyteller reminder, first night
  other?: string;                 // Storyteller reminder, other nights
  act?: ActSpec;
  reminders?: string[];
  setup?: string;                 // setup modifier text
}

const R = (name: string, team: Team, script: ScriptId, icon: string, ability: string, tip: string, extra: Partial<RoleDef> = {}): RoleDef =>
  ({ name, team, script, icon, ability, tip, ...extra });

export const ROLES: Record<string, RoleDef> = {};
const add = (...defs: RoleDef[]) => { for (const d of defs) ROLES[d.name] = d; };

/* ───────────── Trouble Brewing ───────────── */
add(
  R("Washerwoman", "townsfolk", "tb", "🧺", "You start knowing that 1 of 2 players is a particular Townsfolk.",
    "Your info is solid early. Share it once you trust someone, it confirms a good player.",
    { first: "Show a Townsfolk character and point to two players, one of whom has it." }),
  R("Librarian", "townsfolk", "tb", "📚", "You start knowing that 1 of 2 players is a particular Outsider. (Or that zero are in play.)",
    "Outsiders are good, so you can vouch for one of two people, or prove there are none.",
    { first: "Show an Outsider character and point to two players, one of whom has it. Or show 0." }),
  R("Investigator", "townsfolk", "tb", "🔎", "You start knowing that 1 of 2 players is a particular Minion.",
    "One of your two players is evil. Watch both closely before you accuse.",
    { first: "Show a Minion character and point to two players, one of whom has it." }),
  R("Chef", "townsfolk", "tb", "🍳", "You start knowing how many pairs of evil players there are.",
    "A pair means two evil players sitting next to each other. Zero is very useful too.",
    { first: "Give a number: how many pairs of evil players are neighbours." }),
  R("Empath", "townsfolk", "tb", "💞", "Each night, you learn how many of your 2 alive neighbours are evil.",
    "Your neighbours change as people die. Track your numbers night by night.",
    { first: "Give a number: evil players among the two living neighbours.", other: "Give a number: evil players among the two living neighbours." }),
  R("Fortune Teller", "townsfolk", "tb", "🔮", "Each night, choose 2 players: you learn if either is a Demon. There is a good player that registers as a Demon to you.",
    "Check yourself with someone you trust to find your red herring. A Yes is never certain.",
    { first: "The Fortune Teller chooses two players. Say yes if either is the Demon or the red herring.", other: "The Fortune Teller chooses two players. Say yes if either is the Demon or the red herring.",
      act: { min: 2, max: 2, when: "both", self: true, target: "any", prompt: "Choose 2 players to read" }, reminders: ["Red herring"] }),
  R("Undertaker", "townsfolk", "tb", "⚰️", "Each night*, you learn which character died by execution today.",
    "You can confirm or expose what an executed player claimed.",
    { other: "If a player was executed today, show their character." }),
  R("Monk", "townsfolk", "tb", "📿", "Each night*, choose a player (not yourself): they are safe from the Demon tonight.",
    "Protect players who have claimed strong info roles.",
    { other: "The Monk chooses a player to protect from the Demon.", act: { min: 1, max: 1, when: "other", self: false, target: "alive", prompt: "Choose a player to protect tonight" }, reminders: ["Safe"] }),
  R("Ravenkeeper", "townsfolk", "tb", "🪶", "If you die at night, you are woken to choose a player: you learn their character.",
    "Dying at night is your moment. Pick the person you most need to understand.",
    { other: "If the Ravenkeeper died tonight, they choose a player and learn their character.", act: { min: 1, max: 1, when: "other", self: true, target: "any", prompt: "You were killed. Choose a player to learn their character" } }),
  R("Virgin", "townsfolk", "tb", "🕊️", "The 1st time you are nominated, if the nominator is a Townsfolk, they are executed immediately.",
    "Getting nominated by a Townsfolk proves you both. It only works once.", { reminders: ["No ability"] }),
  R("Slayer", "townsfolk", "tb", "🏹", "Once per game, during the day, publicly choose a player: if they are the Demon, they die.",
    "Save your shot for a strong suspect. Anyone can pretend to shoot, so bluffs happen.", { reminders: ["No ability"] }),
  R("Soldier", "townsfolk", "tb", "🛡️", "You are safe from the Demon.",
    "The Demon can't kill you, so evil may try to get you executed instead."),
  R("Mayor", "townsfolk", "tb", "🎩", "If only 3 players live & no execution occurs, your team wins. If you die at night, another player might die instead.",
    "At three players left, convince the town not to execute anyone."),
  R("Butler", "outsider", "tb", "🛎️", "Each night, choose a player (not yourself): tomorrow, you may only vote if they are voting too.",
    "Pick a master you trust. Your vote only counts when theirs does.",
    { first: "The Butler chooses a master.", other: "The Butler chooses a master.", act: { min: 1, max: 1, when: "both", self: false, target: "any", prompt: "Choose your master" }, reminders: ["Master"] }),
  R("Drunk", "outsider", "tb", "🍺", "You do not know you are the Drunk. You think you are a Townsfolk character, but you are not.",
    "You'll never see this card. The Drunk believes they are a Townsfolk.", { setup: "Choose a Townsfolk the Drunk believes they are." }),
  R("Recluse", "outsider", "tb", "🏚️", "You might register as evil & as a Minion or Demon, even if dead.",
    "Abilities may see you as evil. Tell the town early so they don't kill you for it."),
  R("Saint", "outsider", "tb", "😇", "If you die by execution, your team loses.",
    "Make sure good knows not to execute you, but evil will want to."),
  R("Poisoner", "minion", "tb", "🧪", "Each night, choose a player: they are poisoned tonight and tomorrow day.",
    "Poison the strongest info role so their next result is wrong.",
    { first: "The Poisoner chooses a player to poison.", other: "The Poisoner chooses a player to poison.", act: { min: 1, max: 1, when: "both", self: true, target: "any", prompt: "Choose a player to poison" }, reminders: ["Poisoned"] }),
  R("Spy", "minion", "tb", "🕵️", "Each night, you see the Grimoire. You might register as good & as a Townsfolk or Outsider, even if dead.",
    "You know every character. Feed your Demon targets and claim something safe.",
    { first: "Show the Spy the Grimoire.", other: "Show the Spy the Grimoire." }),
  R("Scarlet Woman", "minion", "tb", "💋", "If there are 5 or more players alive & the Demon dies, you become the Demon. (Travellers don't count.)",
    "If the Demon is executed while 5+ are alive, you secretly take over.",
    { other: "If the Scarlet Woman became the Demon today, wake them and show them they are the Imp." }),
  R("Baron", "minion", "tb", "💰", "There are extra Outsiders in play. [+2 Outsiders]",
    "Your setup adds two Outsiders. Bluff as one of them.", { setup: "+2 Outsiders" }),
  R("Imp", "demon", "tb", "😈", "Each night*, choose a player: they die. If you kill yourself this way, a Minion becomes the Imp.",
    "Bluff as one of your three not-in-play characters. Killing yourself passes the Demon to a Minion.",
    { other: "The Imp chooses a player to kill.", act: { min: 1, max: 1, when: "other", self: true, target: "any", prompt: "Choose a player to kill" }, reminders: ["Dead"] }),
);

/* ───────────── Bad Moon Rising ───────────── */
add(
  R("Grandmother", "townsfolk", "bmr", "👵", "You start knowing a good player & their character. If the Demon kills them, you die too.",
    "You know one good player for sure. Keeping them alive keeps you alive.",
    { first: "Point to a good player and show their character." , reminders: ["Grandchild"] }),
  R("Sailor", "townsfolk", "bmr", "⚓", "Each night, choose an alive player: either you or they are drunk until dusk. You can't die.",
    "You can't die while sober. Choosing an evil player can drunk them.",
    { first: "The Sailor chooses a living player.", other: "The Sailor chooses a living player.", act: { min: 1, max: 1, when: "both", self: false, target: "alive", prompt: "Choose a player to drink with" }, reminders: ["Drunk"] }),
  R("Chambermaid", "townsfolk", "bmr", "🧹", "Each night, choose 2 alive players (not yourself): you learn how many woke tonight due to their ability.",
    "Find out who really has a night ability.",
    { first: "The Chambermaid chooses two players. Give how many woke tonight.", other: "The Chambermaid chooses two players. Give how many woke tonight.", act: { min: 2, max: 2, when: "both", self: false, target: "alive", prompt: "Choose 2 players to check" } }),
  R("Exorcist", "townsfolk", "bmr", "✝️", "Each night*, choose a player (different to last night): the Demon, if chosen, learns who you are then doesn't wake tonight.",
    "Hit the Demon and nobody dies to them tonight.",
    { other: "The Exorcist chooses a player. If it's the Demon, the Demon learns who the Exorcist is.", act: { min: 1, max: 1, when: "other", self: false, target: "any", prompt: "Choose a player to exorcise" } }),
  R("Innkeeper", "townsfolk", "bmr", "🏨", "Each night*, choose 2 players: they can't die tonight, but 1 is drunk until dusk.",
    "Two guests survive the night. One of them wakes up drunk.",
    { other: "The Innkeeper chooses two players. They are protected; one is drunk.", act: { min: 2, max: 2, when: "other", self: true, target: "alive", prompt: "Choose 2 guests to protect" }, reminders: ["Protected", "Drunk"] }),
  R("Gambler", "townsfolk", "bmr", "🎲", "Each night*, choose a player & guess their character: if you guess wrong, you die.",
    "Bet on what you're sure of. A correct guess is quiet proof.",
    { other: "The Gambler chooses a player and a character. If wrong, they die.", act: { min: 1, max: 1, when: "other", self: false, target: "any", char: "any", prompt: "Choose a player and guess their character" } }),
  R("Gossip", "townsfolk", "bmr", "🗣️", "Each day, you may make a public statement. Tonight, if it was true, a player dies.",
    "Say something you suspect is true. A death that night confirms it.",
    { other: "If the Gossip's statement today was true, a player of your choice dies." }),
  R("Courtier", "townsfolk", "bmr", "🍷", "Once per game, at night, choose a character: they are drunk for 3 nights & 3 days.",
    "Name the Demon character to stop the killing for three nights.",
    { first: "The Courtier may choose a character to make drunk.", other: "The Courtier may choose a character to make drunk.", act: { min: 0, max: 0, when: "both", char: "any", optional: true, once: true, prompt: "Choose a character to make drunk" }, reminders: ["Drunk 3", "Drunk 2", "Drunk 1"] }),
  R("Professor", "townsfolk", "bmr", "🎓", "Once per game, at night*, choose a dead player: if they are a Townsfolk, they are resurrected.",
    "Bring back a dead info role who proved themselves.",
    { other: "The Professor may choose a dead player to resurrect.", act: { min: 1, max: 1, when: "other", target: "dead", optional: true, once: true, prompt: "Choose a dead player to resurrect" } }),
  R("Minstrel", "townsfolk", "bmr", "🎻", "When a Minion dies by execution, all other players (except Travellers) are drunk until dusk tomorrow.",
    "Executing a Minion jams evil's abilities for a whole night."),
  R("Tea Lady", "townsfolk", "bmr", "🫖", "If both your alive neighbours are good, they can't die.",
    "Your good neighbours are untouchable. That tells you a lot."),
  R("Pacifist", "townsfolk", "bmr", "☮️", "Executed good players might not die.",
    "A survived execution is a big hint that the player was good."),
  R("Fool", "townsfolk", "bmr", "🃏", "The first time you die, you don't.",
    "You can take a hit. Surviving is your proof."),
  R("Tinker", "outsider", "bmr", "🔧", "You might die at any time.",
    "Sudden deaths might be you, not the Demon."),
  R("Moonchild", "outsider", "bmr", "🌙", "When you learn that you died, publicly choose 1 alive player. Tonight, if it was a good player, they die.",
    "When you die, point at someone you believe is evil."),
  R("Goon", "outsider", "bmr", "👊", "Each night, the 1st player to choose you with their ability is drunk until dusk. You become their alignment.",
    "Whoever targets you first decides which side you're on."),
  R("Lunatic", "outsider", "bmr", "🤪", "You think you are a Demon, but you are not. The Demon knows who you are & who you choose at night.",
    "You'll never see this card. The Lunatic believes they are the Demon.", { setup: "Choose a Demon the Lunatic believes they are." }),
  R("Godfather", "minion", "bmr", "🕴️", "You start knowing which Outsiders are in play. If 1 died today, choose a player tonight: they die. [−1 or +1 Outsider]",
    "Kill when an Outsider dies. Bluff as an Outsider that isn't in play.",
    { first: "Show the Godfather which Outsiders are in play.", other: "If an Outsider died today, the Godfather chooses a player to kill.", act: { min: 1, max: 1, when: "other", target: "alive", optional: true, prompt: "If an Outsider died today, choose a player to kill" }, setup: "−1 or +1 Outsider" }),
  R("Devil's Advocate", "minion", "bmr", "⚖️", "Each night, choose a living player (different to last night): if executed tomorrow, they don't die.",
    "Protect your Demon from the noose.",
    { first: "The Devil's Advocate chooses a living player.", other: "The Devil's Advocate chooses a living player.", act: { min: 1, max: 1, when: "both", self: true, target: "alive", prompt: "Choose a player to protect from execution" }, reminders: ["Survives execution"] }),
  R("Assassin", "minion", "bmr", "🗡️", "Once per game, at night*, choose a player: they die, even if for some reason they could not.",
    "Save it for a protected player who must go.",
    { other: "The Assassin may choose a player to kill.", act: { min: 1, max: 1, when: "other", target: "alive", optional: true, once: true, prompt: "Choose a player to assassinate" } }),
  R("Mastermind", "minion", "bmr", "🧠", "If the Demon dies by execution (ending the game), play for 1 more day. If a player is then executed, their team loses.",
    "If your Demon is executed, you get one more day to win."),
  R("Zombuul", "demon", "bmr", "🧟", "Each night*, if no-one died today, choose a player: they die. The 1st time you die, you live but register as dead.",
    "Only kill when nobody died today. Your first death is fake.",
    { other: "If nobody died today, the Zombuul chooses a player to kill.", act: { min: 1, max: 1, when: "other", self: true, target: "any", optional: true, prompt: "If no one died today, choose a player to kill" } }),
  R("Pukka", "demon", "bmr", "🦂", "Each night, choose a player: they are poisoned. The previously poisoned player dies then becomes healthy.",
    "Your kills are delayed a night. Victims are poisoned first.",
    { first: "The Pukka chooses a player to poison.", other: "The Pukka chooses a player to poison. The previous one dies.", act: { min: 1, max: 1, when: "both", self: true, target: "any", prompt: "Choose a player to poison" } }),
  R("Shabaloth", "demon", "bmr", "👹", "Each night*, choose 2 players: they die. A dead player you chose last night might be regurgitated.",
    "Two kills a night, but your victims might come back.",
    { other: "The Shabaloth chooses two players to kill.", act: { min: 2, max: 2, when: "other", self: true, target: "any", prompt: "Choose 2 players to kill" } }),
  R("Po", "demon", "bmr", "🔥", "Each night*, you may choose a player: they die. If your last choice was no-one, choose 3 players tonight.",
    "Skip a night to strike three players the next.",
    { other: "The Po may choose a player, or none to charge for three kills next time.", act: { min: 0, max: 3, when: "other", self: true, target: "any", optional: true, prompt: "Choose a player to kill, or none to charge" } }),
);

/* ───────────── Sects & Violets ───────────── */
add(
  R("Clockmaker", "townsfolk", "snv", "⏰", "You start knowing how many steps from the Demon to its nearest Minion.",
    "A small number means the Demon and a Minion sit close together.",
    { first: "Give the number of steps from the Demon to its nearest Minion." }),
  R("Dreamer", "townsfolk", "snv", "💤", "Each night, choose a player (not yourself or Travellers): you learn 1 good & 1 evil character, 1 of which is correct.",
    "Dream on the same person twice to narrow it down.",
    { first: "The Dreamer chooses a player. Show one good and one evil character, one is correct.", other: "The Dreamer chooses a player. Show one good and one evil character, one is correct.", act: { min: 1, max: 1, when: "both", self: false, target: "any", prompt: "Choose a player to dream about" } }),
  R("Snake Charmer", "townsfolk", "snv", "🐍", "Each night, choose an alive player: a chosen Demon swaps characters & alignments with you & is then poisoned.",
    "Charm the Demon and you become them. Then you're on the other side.",
    { first: "The Snake Charmer chooses a living player.", other: "The Snake Charmer chooses a living player.", act: { min: 1, max: 1, when: "both", self: false, target: "alive", prompt: "Choose a player to charm" } }),
  R("Mathematician", "townsfolk", "snv", "🧮", "Each night, you learn how many players' abilities worked abnormally (since dawn) due to another character's ability.",
    "A high number means drunkenness and poison are everywhere.",
    { first: "Give the number of abilities that malfunctioned.", other: "Give the number of abilities that malfunctioned since dawn." }),
  R("Flowergirl", "townsfolk", "snv", "💐", "Each night*, you learn if a Demon voted today.",
    "Pay attention to who raised their hand each day.",
    { other: "Say yes or no: did the Demon vote today?" }),
  R("Town Crier", "townsfolk", "snv", "🔔", "Each night*, you learn if a Minion nominated today.",
    "Track who nominated. A yes narrows the Minions fast.",
    { other: "Say yes or no: did a Minion nominate today?" }),
  R("Oracle", "townsfolk", "snv", "👁️", "Each night*, you learn how many dead players are evil.",
    "Your count tells the town whether past executions were right.",
    { other: "Give the number of dead evil players." }),
  R("Savant", "townsfolk", "snv", "📜", "Each day, you may visit the Storyteller to learn 2 things in private: 1 is true & 1 is false.",
    "Ask the Storyteller each day. Message them from your notebook."),
  R("Seamstress", "townsfolk", "snv", "🧵", "Once per game, at night, choose 2 players (not yourself): you learn if they are the same alignment.",
    "Wait until you have two players worth checking.",
    { first: "The Seamstress may choose two players. Say if they share an alignment.", other: "The Seamstress may choose two players. Say if they share an alignment.", act: { min: 2, max: 2, when: "both", self: false, target: "any", optional: true, once: true, prompt: "Choose 2 players to compare" } }),
  R("Philosopher", "townsfolk", "snv", "🤔", "Once per game, at night, choose a good character: gain that ability. If this character is in play, they are drunk.",
    "Become the character the town needs most right now.",
    { first: "The Philosopher may choose a good character to become.", other: "The Philosopher may choose a good character to become.", act: { min: 0, max: 0, when: "both", char: "good", optional: true, once: true, prompt: "Choose a good character to become" } }),
  R("Artist", "townsfolk", "snv", "🎨", "Once per game, during the day, privately ask the Storyteller any yes/no question.",
    "Make your one question count. Send it from your notebook."),
  R("Juggler", "townsfolk", "snv", "🤹", "On your 1st day, publicly guess up to 5 players' characters. That night, you learn how many you got correct.",
    "Guess boldly on day one. The count comes that night.",
    { other: "On the first night after the Juggler juggled, give how many guesses were right." }),
  R("Sage", "townsfolk", "snv", "🦉", "If the Demon kills you, you learn that it is 1 of 2 players.",
    "If you die at night, you'll name two suspects, one is the Demon.",
    { other: "If the Demon killed the Sage, point to two players, one is the Demon." }),
  R("Mutant", "outsider", "snv", "🧬", "If you are “mad” about being an Outsider, you might be executed.",
    "Never admit to being an Outsider."),
  R("Sweetheart", "outsider", "snv", "💘", "When you die, 1 player is drunk from now on.",
    "Your death breaks someone's ability for good.",
    { other: "If the Sweetheart died, choose a player to be drunk for the rest of the game." }),
  R("Barber", "outsider", "snv", "💈", "If you died today or tonight, the Demon may choose 2 players (not another Demon) to swap characters.",
    "Your death lets the Demon shuffle characters.",
    { other: "If the Barber died, the Demon may choose two players to swap characters." }),
  R("Klutz", "outsider", "snv", "🍌", "When you learn that you died, publicly choose 1 alive player: if they are evil, your team loses.",
    "Before you die, know who you'd point at."),
  R("Evil Twin", "minion", "snv", "👯", "You & an opposing player know each other. If the good player is executed, evil wins. Good can't win if you both live.",
    "Your good twin knows you. Make the town doubt them.",
    { first: "Wake both twins and show them each other." }),
  R("Witch", "minion", "snv", "🧙", "Each night, choose a player: if they nominate tomorrow, they die. If just 3 players live, you lose this ability.",
    "Curse the loudest accuser.",
    { first: "The Witch chooses a player to curse.", other: "The Witch chooses a player to curse.", act: { min: 1, max: 1, when: "both", self: true, target: "alive", prompt: "Choose a player to curse" }, reminders: ["Cursed"] }),
  R("Cerenovus", "minion", "snv", "🎭", "Each night, choose a player & a good character: they are “mad” they are this character tomorrow, or might be executed.",
    "Force someone into a false claim.",
    { first: "The Cerenovus chooses a player and a good character.", other: "The Cerenovus chooses a player and a good character.", act: { min: 1, max: 1, when: "both", self: false, target: "alive", char: "good", prompt: "Choose a player and the character they must claim" }, reminders: ["Mad"] }),
  R("Pit-Hag", "minion", "snv", "🐸", "Each night*, choose a player & a character they become (if not in play). If a Demon is made, deaths tonight are arbitrary.",
    "Rewrite the town one player at a time.",
    { other: "The Pit-Hag chooses a player and a character for them to become.", act: { min: 1, max: 1, when: "other", self: true, target: "any", char: "notinplay", prompt: "Choose a player and their new character" } }),
  R("Fang Gu", "demon", "snv", "🦇", "Each night*, choose a player: they die. The 1st Outsider this kills becomes an evil Fang Gu & you die instead. [+1 Outsider]",
    "Killing an Outsider jumps your Demon into them.",
    { other: "The Fang Gu chooses a player to kill.", act: { min: 1, max: 1, when: "other", self: true, target: "any", prompt: "Choose a player to kill" }, setup: "+1 Outsider" }),
  R("Vigormortis", "demon", "snv", "💀", "Each night*, choose a player: they die. Minions you kill keep their ability & poison 1 Townsfolk neighbour. [−1 Outsider]",
    "Your dead Minions keep working for you.",
    { other: "The Vigormortis chooses a player to kill.", act: { min: 1, max: 1, when: "other", self: true, target: "any", prompt: "Choose a player to kill" }, setup: "−1 Outsider" }),
  R("No Dashii", "demon", "snv", "🐙", "Each night*, choose a player: they die. Your 2 Townsfolk neighbours are poisoned.",
    "The Townsfolk beside you are poisoned. Bluff carefully.",
    { other: "The No Dashii chooses a player to kill.", act: { min: 1, max: 1, when: "other", self: true, target: "any", prompt: "Choose a player to kill" } }),
  R("Vortox", "demon", "snv", "🌪️", "Each night*, choose a player: they die. Townsfolk abilities yield false info. Each day, if no-one is executed, evil wins.",
    "All Townsfolk info is false. Good must execute every day.",
    { other: "The Vortox chooses a player to kill.", act: { min: 1, max: 1, when: "other", self: true, target: "any", prompt: "Choose a player to kill" } }),
);

export interface ScriptDef {
  id: ScriptId;
  name: string;
  level: string;
  blurb: string;
  roles: string[];
  first: string[];   // night order; "_minion" / "_demon" are info steps
  other: string[];
  auto: boolean;     // can the app run this script without a human Storyteller
}

const byScript = (s: ScriptId) => Object.values(ROLES).filter(r => r.script === s).map(r => r.name);

export const SCRIPTS: Record<ScriptId, ScriptDef> = {
  tb: {
    id: "tb", name: "Trouble Brewing", level: "Beginner",
    blurb: "The classic. Clear information, a single Demon, and bluffs that unravel. Start here.",
    roles: byScript("tb"), auto: true,
    first: ["_minion", "_demon", "Poisoner", "Washerwoman", "Librarian", "Investigator", "Chef", "Empath", "Fortune Teller", "Butler", "Spy"],
    other: ["Poisoner", "Monk", "Scarlet Woman", "Imp", "Ravenkeeper", "Empath", "Fortune Teller", "Undertaker", "Butler", "Spy"],
  },
  bmr: {
    id: "bmr", name: "Bad Moon Rising", level: "Intermediate",
    blurb: "Death everywhere. Protection, resurrection and Demons that kill in strange ways.",
    roles: byScript("bmr"), auto: false,
    first: ["_minion", "Lunatic", "_demon", "Sailor", "Courtier", "Godfather", "Devil's Advocate", "Pukka", "Grandmother", "Chambermaid"],
    other: ["Sailor", "Innkeeper", "Courtier", "Gambler", "Devil's Advocate", "Lunatic", "Exorcist", "Zombuul", "Pukka", "Shabaloth", "Po", "Assassin", "Godfather", "Professor", "Gossip", "Tinker", "Moonchild", "Grandmother", "Chambermaid"],
  },
  snv: {
    id: "snv", name: "Sects & Violets", level: "Intermediate",
    blurb: "Madness and misdirection. Characters change, twins scheme, and the Vortox lies.",
    roles: byScript("snv"), auto: false,
    first: ["_minion", "_demon", "Philosopher", "Snake Charmer", "Evil Twin", "Witch", "Cerenovus", "Clockmaker", "Dreamer", "Seamstress", "Mathematician"],
    other: ["Philosopher", "Snake Charmer", "Witch", "Cerenovus", "Pit-Hag", "Fang Gu", "No Dashii", "Vortox", "Vigormortis", "Barber", "Sweetheart", "Sage", "Dreamer", "Flowergirl", "Town Crier", "Oracle", "Seamstress", "Juggler", "Mathematician"],
  },
};

/** [townsfolk, outsiders, minions, demons] by player count */
export const COUNTS: Record<number, [number, number, number, number]> = {
  5: [3, 0, 1, 1], 6: [3, 1, 1, 1], 7: [5, 0, 1, 1], 8: [5, 1, 1, 1], 9: [5, 2, 1, 1],
  10: [7, 0, 2, 1], 11: [7, 1, 2, 1], 12: [7, 2, 2, 1], 13: [9, 0, 3, 1], 14: [9, 1, 3, 1], 15: [9, 2, 3, 1],
};

export const TEAMS: Team[] = ["townsfolk", "outsider", "minion", "demon"];

export const isEvilTeam = (t: Team) => t === "minion" || t === "demon";

/** Client-facing bundle. */
export const DATA = { roles: ROLES, scripts: SCRIPTS, counts: COUNTS, teams: TEAMS };
