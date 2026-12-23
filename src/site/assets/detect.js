/* verify402: works out what somebody pasted. It runs only in the browser, reads
   text and returns a description of it. It never sends anything, so the caller
   can refuse a secret before any request exists.

   One rule decides everything here: a request is only described as something
   checkable when every part of it is understood. A part we do not know is a
   reason to give no answer, never something to drop quietly. */
(function (root) {
  "use strict";

  var MAX_UINT = "115792089237316195423570985008687907853269984665640564039457584007913129639935";
  // More than any real token supply. An amount above this is "no limit".
  var NO_LIMIT = 1n << 128n;
  var PERMIT2 = "0x000000000022d473030f116ddee9f6b43ac78ba3";
  var ADDRESS = /^0x[0-9a-fA-F]{40}$/;
  var SECRET_KEY = /private.?key|priv.?key|secret.?key|^secret$|mnemonic|seed.?(phrase|words)|^seed$|recovery.?phrase|passphrase|keystore|^(pk|sk)$/i;
  // Fields that hold 64 hex characters for an honest reason.
  var HASH_KEY = /nonce|salt|hash|root|digest|^id$|_?id$|topic|signature|^sig$|^(payto|asset|storagekeys|feepayer)$/i;
  var TOKEN_SITE = /(^|\.)(dexscreener\.com|pump\.fun|birdeye\.so|geckoterminal\.com|dextools\.io|gmgn\.ai|four\.meme|jup\.ag)$/i;
  var EXPLORER = /(^|\.)(etherscan\.io|basescan\.org|arbiscan\.io|bscscan\.com|polygonscan\.com|snowtrace\.io|solscan\.io|tronscan\.org|suiscan\.xyz|tonviewer\.com|tonscan\.org)$/i;
  // The public BIP-39 English list: the only words a recovery phrase is made of.
  var WORDS = new Set("abandon ability able about above absent absorb abstract absurd abuse access accident account accuse achieve acid acoustic acquire across act action actor actress actual adapt add addict address adjust admit adult advance advice aerobic affair afford afraid again age agent agree ahead aim air airport aisle alarm album alcohol alert alien all alley allow almost alone alpha already also alter always amateur amazing among amount amused analyst anchor ancient anger angle angry animal ankle announce annual another answer antenna antique anxiety any apart apology appear apple approve april arch arctic area arena argue arm armed armor army around arrange arrest arrive arrow art artefact artist artwork ask aspect assault asset assist assume asthma athlete atom attack attend attitude attract auction audit august aunt author auto autumn average avocado avoid awake aware away awesome awful awkward axis baby bachelor bacon badge bag balance balcony ball bamboo banana banner bar barely bargain barrel base basic basket battle beach bean beauty because become beef before begin behave behind believe below belt bench benefit best betray better between beyond bicycle bid bike bind biology bird birth bitter black blade blame blanket blast bleak bless blind blood blossom blouse blue blur blush board boat body boil bomb bone bonus book boost border boring borrow boss bottom bounce box boy bracket brain brand brass brave bread breeze brick bridge brief bright bring brisk broccoli broken bronze broom brother brown brush bubble buddy budget buffalo build bulb bulk bullet bundle bunker burden burger burst bus business busy butter buyer buzz cabbage cabin cable cactus cage cake call calm camera camp can canal cancel candy cannon canoe canvas canyon capable capital captain car carbon card cargo carpet carry cart case cash casino castle casual cat catalog catch category cattle caught cause caution cave ceiling celery cement census century cereal certain chair chalk champion change chaos chapter charge chase chat cheap check cheese chef cherry chest chicken chief child chimney choice choose chronic chuckle chunk churn cigar cinnamon circle citizen city civil claim clap clarify claw clay clean clerk clever click client cliff climb clinic clip clock clog close cloth cloud clown club clump cluster clutch coach coast coconut code coffee coil coin collect color column combine come comfort comic common company concert conduct confirm congress connect consider control convince cook cool copper copy coral core corn correct cost cotton couch country couple course cousin cover coyote crack cradle craft cram crane crash crater crawl crazy cream credit creek crew cricket crime crisp critic crop cross crouch crowd crucial cruel cruise crumble crunch crush cry crystal cube culture cup cupboard curious current curtain curve cushion custom cute cycle dad damage damp dance danger daring dash daughter dawn day deal debate debris decade december decide decline decorate decrease deer defense define defy degree delay deliver demand demise denial dentist deny depart depend deposit depth deputy derive describe desert design desk despair destroy detail detect develop device devote diagram dial diamond diary dice diesel diet differ digital dignity dilemma dinner dinosaur direct dirt disagree discover disease dish dismiss disorder display distance divert divide divorce dizzy doctor document dog doll dolphin domain donate donkey donor door dose double dove draft dragon drama drastic draw dream dress drift drill drink drip drive drop drum dry duck dumb dune during dust dutch duty dwarf dynamic eager eagle early earn earth easily east easy echo ecology economy edge edit educate effort egg eight either elbow elder electric elegant element elephant elevator elite else embark embody embrace emerge emotion employ empower empty enable enact end endless endorse enemy energy enforce engage engine enhance enjoy enlist enough enrich enroll ensure enter entire entry envelope episode equal equip era erase erode erosion error erupt escape essay essence estate eternal ethics evidence evil evoke evolve exact example excess exchange excite exclude excuse execute exercise exhaust exhibit exile exist exit exotic expand expect expire explain expose express extend extra eye eyebrow fabric face faculty fade faint faith fall false fame family famous fan fancy fantasy farm fashion fat fatal father fatigue fault favorite feature february federal fee feed feel female fence festival fetch fever few fiber fiction field figure file film filter final find fine finger finish fire firm first fiscal fish fit fitness fix flag flame flash flat flavor flee flight flip float flock floor flower fluid flush fly foam focus fog foil fold follow food foot force forest forget fork fortune forum forward fossil foster found fox fragile frame frequent fresh friend fringe frog front frost frown frozen fruit fuel fun funny furnace fury future gadget gain galaxy gallery game gap garage garbage garden garlic garment gas gasp gate gather gauge gaze general genius genre gentle genuine gesture ghost giant gift giggle ginger giraffe girl give glad glance glare glass glide glimpse globe gloom glory glove glow glue goat goddess gold good goose gorilla gospel gossip govern gown grab grace grain grant grape grass gravity great green grid grief grit grocery group grow grunt guard guess guide guilt guitar gun gym habit hair half hammer hamster hand happy harbor hard harsh harvest hat have hawk hazard head health heart heavy hedgehog height hello helmet help hen hero hidden high hill hint hip hire history hobby hockey hold hole holiday hollow home honey hood hope horn horror horse hospital host hotel hour hover hub huge human humble humor hundred hungry hunt hurdle hurry hurt husband hybrid ice icon idea identify idle ignore ill illegal illness image imitate immense immune impact impose improve impulse inch include income increase index indicate indoor industry infant inflict inform inhale inherit initial inject injury inmate inner innocent input inquiry insane insect inside inspire install intact interest into invest invite involve iron island isolate issue item ivory jacket jaguar jar jazz jealous jeans jelly jewel job join joke journey joy judge juice jump jungle junior junk just kangaroo keen keep ketchup key kick kid kidney kind kingdom kiss kit kitchen kite kitten kiwi knee knife knock know lab label labor ladder lady lake lamp language laptop large later latin laugh laundry lava law lawn lawsuit layer lazy leader leaf learn leave lecture left leg legal legend leisure lemon lend length lens leopard lesson letter level liar liberty library license life lift light like limb limit link lion liquid list little live lizard load loan lobster local lock logic lonely long loop lottery loud lounge love loyal lucky luggage lumber lunar lunch luxury lyrics machine mad magic magnet maid mail main major make mammal man manage mandate mango mansion manual maple marble march margin marine market marriage mask mass master match material math matrix matter maximum maze meadow mean measure meat mechanic medal media melody melt member memory mention menu mercy merge merit merry mesh message metal method middle midnight milk million mimic mind minimum minor minute miracle mirror misery miss mistake mix mixed mixture mobile model modify mom moment monitor monkey monster month moon moral more morning mosquito mother motion motor mountain mouse move movie much muffin mule multiply muscle museum mushroom music must mutual myself mystery myth naive name napkin narrow nasty nation nature near neck need negative neglect neither nephew nerve nest net network neutral never news next nice night noble noise nominee noodle normal north nose notable note nothing notice novel now nuclear number nurse nut oak obey object oblige obscure observe obtain obvious occur ocean october odor off offer office often oil okay old olive olympic omit once one onion online only open opera opinion oppose option orange orbit orchard order ordinary organ orient original orphan ostrich other outdoor outer output outside oval oven over own owner oxygen oyster ozone pact paddle page pair palace palm panda panel panic panther paper parade parent park parrot party pass patch path patient patrol pattern pause pave payment peace peanut pear peasant pelican pen penalty pencil people pepper perfect permit person pet phone photo phrase physical piano picnic picture piece pig pigeon pill pilot pink pioneer pipe pistol pitch pizza place planet plastic plate play please pledge pluck plug plunge poem poet point polar pole police pond pony pool popular portion position possible post potato pottery poverty powder power practice praise predict prefer prepare present pretty prevent price pride primary print priority prison private prize problem process produce profit program project promote proof property prosper protect proud provide public pudding pull pulp pulse pumpkin punch pupil puppy purchase purity purpose purse push put puzzle pyramid quality quantum quarter question quick quit quiz quote rabbit raccoon race rack radar radio rail rain raise rally ramp ranch random range rapid rare rate rather raven raw razor ready real reason rebel rebuild recall receive recipe record recycle reduce reflect reform refuse region regret regular reject relax release relief rely remain remember remind remove render renew rent reopen repair repeat replace report require rescue resemble resist resource response result retire retreat return reunion reveal review reward rhythm rib ribbon rice rich ride ridge rifle right rigid ring riot ripple risk ritual rival river road roast robot robust rocket romance roof rookie room rose rotate rough round route royal rubber rude rug rule run runway rural sad saddle sadness safe sail salad salmon salon salt salute same sample sand satisfy satoshi sauce sausage save say scale scan scare scatter scene scheme school science scissors scorpion scout scrap screen script scrub sea search season seat second secret section security seed seek segment select sell seminar senior sense sentence series service session settle setup seven shadow shaft shallow share shed shell sheriff shield shift shine ship shiver shock shoe shoot shop short shoulder shove shrimp shrug shuffle shy sibling sick side siege sight sign silent silk silly silver similar simple since sing siren sister situate six size skate sketch ski skill skin skirt skull slab slam sleep slender slice slide slight slim slogan slot slow slush small smart smile smoke smooth snack snake snap sniff snow soap soccer social sock soda soft solar soldier solid solution solve someone song soon sorry sort soul sound soup source south space spare spatial spawn speak special speed spell spend sphere spice spider spike spin spirit split spoil sponsor spoon sport spot spray spread spring spy square squeeze squirrel stable stadium staff stage stairs stamp stand start state stay steak steel stem step stereo stick still sting stock stomach stone stool story stove strategy street strike strong struggle student stuff stumble style subject submit subway success such sudden suffer sugar suggest suit summer sun sunny sunset super supply supreme sure surface surge surprise surround survey suspect sustain swallow swamp swap swarm swear sweet swift swim swing switch sword symbol symptom syrup system table tackle tag tail talent talk tank tape target task taste tattoo taxi teach team tell ten tenant tennis tent term test text thank that theme then theory there they thing this thought three thrive throw thumb thunder ticket tide tiger tilt timber time tiny tip tired tissue title toast tobacco today toddler toe together toilet token tomato tomorrow tone tongue tonight tool tooth top topic topple torch tornado tortoise toss total tourist toward tower town toy track trade traffic tragic train transfer trap trash travel tray treat tree trend trial tribe trick trigger trim trip trophy trouble truck true truly trumpet trust truth try tube tuition tumble tuna tunnel turkey turn turtle twelve twenty twice twin twist two type typical ugly umbrella unable unaware uncle uncover under undo unfair unfold unhappy uniform unique unit universe unknown unlock until unusual unveil update upgrade uphold upon upper upset urban urge usage use used useful useless usual utility vacant vacuum vague valid valley valve van vanish vapor various vast vault vehicle velvet vendor venture venue verb verify version very vessel veteran viable vibrant vicious victory video view village vintage violin virtual virus visa visit visual vital vivid vocal voice void volcano volume vote voyage wage wagon wait walk wall walnut want warfare warm warrior wash wasp waste water wave way wealth weapon wear weasel weather web wedding weekend weird welcome west wet whale what wheat wheel when where whip whisper wide width wife wild will win window wine wing wink winner winter wire wisdom wise wish witness wolf woman wonder wood wool word work world worry worth wrap wreck wrestle wrist write wrong yard year yellow you young youth zebra zero zone zoo".split(" "));
  // Common in sentences, never in a recovery phrase of any language we know.
  var PROSE = new Set("the and for with from your please whether has have are was were not but does into before after which their they would should there these when".split(" "));

  // For finding secrets only. A request is always read exactly as it was
  // pasted: cleaning it first could turn two different fields into one.
  function clean(text) {
    return String(text == null ? "" : text).normalize("NFKC").replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF\u00AD]/g, "").trim();
  }

  // A recovery phrase, whatever stands between the words: 12 in a row of which
  // at least 10 are on the list. Another language: exactly 12 to 24 bare words.
  function hasPhrase(text) {
    var words = String(text).toLowerCase().match(/\p{L}+/gu) || [], hits = 0;
    for (var i = 0; i < words.length; i++) {
      if (WORDS.has(words[i])) hits++;
      if (i >= 12 && WORDS.has(words[i - 12])) hits--;
      if (i >= 11 && hits >= 10) return true;
    }
    return [12, 15, 18, 21, 24].indexOf(words.length) >= 0 && !/[^\p{L}\p{M}\d\s.,;:|()"'\[\]-]/u.test(text) && !/[.!?]\s+\p{Lu}/u.test(text)
      && words.every(function (w) { return w.length >= 3 && w.length <= 12 && !PROSE.has(w); });
  }
  var KEY_TEXT = [
    /-----BEGIN [A-Z ]*PRIVATE KEY/, /(^|[^0-9A-Za-z])suiprivkey1[0-9a-z]{20,}/i, /(^|[^0-9A-Za-z])[xyz]prv[0-9A-Za-z]{50,}/,
    /(^|[^0-9A-Za-z])[5KL][1-9A-HJ-NP-Za-km-z]{50,51}(?![0-9A-Za-z])/
  ];
  // A bare 32-byte value or a full Solana key pair: a key, or a transaction
  // number. Nobody can tell them apart, so both are refused.
  var HASH_TEXT = /(^|[^0-9a-fA-F])(0x)?[0-9a-fA-F]{64}(?![0-9a-fA-F])|(^|[^0-9A-Za-z+/=_-])[1-9A-HJ-NP-Za-km-z]{86,88}(?![0-9A-Za-z+/=_-])/;

  function decoded(text) { try { return decodeURIComponent(text); } catch (e) { return text; } }

  // Why this text must not leave the browser, or "" when nothing was found.
  function secretIn(text) {
    var t = clean(text);
    if (/%[0-9a-f]{2}/i.test(t)) t = decoded(t);
    if (KEY_TEXT.some(function (r) { return r.test(t); })) return "key";
    if (HASH_TEXT.test(t)) return "hash";
    return hasPhrase(t) ? "phrase" : "";
  }
  // The same question for a whole request. Callers run it on the exact body
  // they are about to send, so no field and no depth can be forgotten.
  function secretInside(value, key, hashesAreNormal) {
    if (value == null || typeof value === "boolean") return "";
    // A schema may name a field "secret" without holding one: only a plain value counts.
    if (SECRET_KEY.test(key || "") && value !== "" && (typeof value !== "object" || Array.isArray(value) && value.length)) return "key";
    if (typeof value !== "object") {
      var why = secretIn(value);
      return why === "hash" && (hashesAreNormal || HASH_KEY.test(key || "")) ? "" : why;
    }
    if (Array.isArray(value)) {
      if (value.length >= 32 && value.every(function (n) { return Number.isInteger(n) && n >= 0 && n < 256; })) return "key";
      if (value.length >= 12 && value.every(function (w) { return typeof w === "string"; }) && hasPhrase(value.join(" "))) return "phrase";
    }
    var found = "";
    Object.keys(value).some(function (k) {
      found = (Array.isArray(value) ? "" : hasPhrase(k) ? "phrase" : "") || secretInside(value[k], Array.isArray(value) ? key : k, hashesAreNormal);
      return found;
    });
    return found;
  }

  var HIDDEN = /[\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/;
  // Every field name in a wallet request is plain ASCII. A name that only
  // looks like another one is how a request says two things at once.
  function plainNames(value) {
    if (!value || typeof value !== "object") return true;
    return Object.keys(value).every(function (k) { return (Array.isArray(value) || /^[\x20-\x7e]*$/.test(k)) && plainNames(value[k]); });
  }
  // JSON.parse keeps the last of two equal names without a word. Other readers
  // keep the first, so a repeated name inside one object is refused.
  function repeatedName(text) {
    var open = [], i = 0, m, token = /"(?:[^"\\]|\\.)*"|[{}[\]:,]/g, last = "";
    while ((m = token.exec(text)) && i++ < 200000) {
      var t = m[0];
      if (t === "{") open.push(new Set()); else if (t === "[") open.push(null); else if (t === "}" || t === "]") open.pop();
      else if (t === ":" && last) {
        var names = open[open.length - 1], name;
        try { name = JSON.parse(last); } catch (e) { return true; }
        if (names) { if (names.has(name)) return true; names.add(name); }
      }
      last = t.charAt(0) === '"' ? t : "";
    }
    return false;
  }

  function secret(why) { return { type: "secret", why: why }; }
  function unknown(why) { return why ? { type: "unknown", why: why } : { type: "unknown" }; }

  function chainNumber(v) {
    if (typeof v !== "string" && typeof v !== "number") return null;
    var s = String(v).replace(/^eip155:/, "");
    var n = /^0x[0-9a-f]+$/i.test(s) ? parseInt(s, 16) : /^\d+$/.test(s) ? Number(s) : NaN;
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }
  // Only a number written the way a wallet writes it. BigInt alone would turn
  // true into 1 and an empty list into 0.
  function wholeNumber(v) {
    if (typeof v === "number") return Number.isSafeInteger(v) && v >= 0 ? String(v) : null;
    return typeof v === "string" && /^(\d+|0x[0-9a-f]+)$/.test(v) && v.length < 100 ? BigInt(v).toString() : null;
  }
  function isAddress(v) { return typeof v === "string" && ADDRESS.test(v); }
  function word(hex) { return hex.padStart(64, "0"); }
  function call(selector, address, amount) {
    return selector + word(address.toLowerCase().slice(2)) + word(BigInt(amount).toString(16));
  }

  // Exact names: "Data" is not "data", and a wallet would ignore it.
  var TX_KEYS = ["to", "data", "input", "value", "from", "chainId", "gas", "gasLimit", "gasPrice", "maxFeePerGas", "maxPriorityFeePerGas", "nonce", "type", "accessList"];
  var EXTRA_PART = "This transaction has a part we do not read, so we cannot judge it. Do not sign it unless you know exactly what it does.";
  function given(v) { return v != null && v !== ""; }

  function transaction(tx, chain, fromWallet) {
    // A wallet request writes every number as hex. Without 0x, one wallet reads
    // ten and another sixteen.
    if (fromWallet && [tx.value, tx.chainId, tx.gas, tx.gasPrice, tx.maxFeePerGas].some(function (n) { return typeof n === "string" && n && !/^(0x|eip155:)/.test(n); })) return unknown("A number in this wallet request is not written the way wallets write it, so it can be read in two ways. Do not sign it.");
    var delegates = Object.keys(tx).some(function (k) { return /authorization/i.test(k); }) || /^(0x0?4|4)$/i.test(String(tx.type));
    if (delegates) return unknown("This transaction can hand control of your whole wallet to a contract. We cannot check that yet. Do not sign it unless you started it in your own wallet's settings.");
    if (Object.keys(tx).some(function (k) { return TX_KEYS.indexOf(k) < 0; })) return unknown(EXTRA_PART);
    // The fee is not part of the check, so an absurd one is said out loud.
    var price = wholeNumber(tx.gasPrice) || wholeNumber(tx.maxFeePerGas), units = wholeNumber(tx.gas) || wholeNumber(tx.gasLimit) || "21000";
    if (price && BigInt(price) * BigInt(units) > 50000000000000000n && BigInt(price) > 1000000000000n) return unknown("The network fee in this transaction is far above normal. Do not sign it before you know why.");
    var parts = [tx.data, tx.input].filter(given);
    if (parts.some(function (p) { return typeof p !== "string" || !/^0x([0-9a-f]{2})*$/i.test(p); })) return unknown("The data in this transaction is cut off or damaged. Copy all of it.");
    if (parts.length === 2 && parts[0].toLowerCase() !== parts[1].toLowerCase()) return unknown("This transaction carries two different sets of data, which is a way to hide one of them. Do not sign it.");
    if (given(tx.to) && !isAddress(tx.to)) return unknown("The address this transaction goes to is not a full address.");
    if (fromWallet && !given(tx.to)) return unknown("This transaction goes to no address: it would create a new contract. We cannot judge that.");
    var id = given(tx.chainId) ? tx.chainId : chain;
    if (given(id) && chainNumber(id) === null) return unknown("The network in this transaction is not one we can read.");
    if (given(tx.chainId) && given(chain) && chainNumber(chain) !== chainNumber(tx.chainId)) return unknown("This request names two different networks. Do not sign it.");
    var value = given(tx.value) ? wholeNumber(tx.value) : "0";
    if (value === null) return unknown("The value in this transaction is not a number we can read.");
    return { type: "transaction", to: tx.to || "", data: parts[0] || "0x", value: value, chainId: chainNumber(id), from: isAddress(tx.from) ? tx.from : "" };
  }

  // The signatures we know, written exactly as their contracts define them. A
  // wallet signs only the fields listed in "types", so a field that is missing,
  // added or renamed means the text says one thing and the signature another.
  var DETAILS = "address token,uint160 amount,uint48 expiration,uint48 nonce";
  var KNOWN = {
    Permit: [
      { is: "address owner,address spender,uint256 value,uint256 nonce,uint256 deadline", read: function (m) { return [m.spender, m.value, m.owner]; } },
      { is: "address holder,address spender,uint256 nonce,uint256 expiry,bool allowed", read: function (m) { return [m.spender, m.allowed === true ? MAX_UINT : m.allowed === false ? "0" : null, m.holder]; } }
    ],
    PermitSingle: [{ is: "PermitDetails details,address spender,uint256 sigDeadline", inner: ["details", "PermitDetails", DETAILS], permit2: true }],
    PermitTransferFrom: [{ is: "TokenPermissions permitted,address spender,uint256 nonce,uint256 deadline", inner: ["permitted", "TokenPermissions", "address token,uint256 amount"], permit2: true }]
  };
  var MOVES = "address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce";

  function shapeOf(types, name) {
    var t = types && Object.prototype.hasOwnProperty.call(types, name) ? types[name] : null;
    return Array.isArray(t) ? t.map(function (f) { return f && f.type + " " + f.name; }).join(",") : "";
  }
  function onlyThese(value, shape) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    var names = shape.split(",").map(function (f) { return f.split(" ")[1]; });
    return Object.keys(value).length === names.length && names.every(function (n) { return Object.prototype.hasOwnProperty.call(value, n); });
  }

  // A signature that moves tokens works like a transaction the wallet does not
  // show. The ones with an exact equivalent are checked as that equivalent.
  function typedData(d) {
    var m = d.message, dom = d.domain || {}, name = typeof d.primaryType === "string" ? d.primaryType : "";
    var shape = shapeOf(d.types, name), contract = dom.verifyingContract;
    // A batch is not converted, but the person should know what it is.
    var none = /^Permit(Batch|BatchTransferFrom|BatchWitnessTransferFrom)$/.test(name)
      ? { type: "typed", name: name, warn: "This one signature gives permission over several tokens at once. Drainer sites use it to empty a wallet in one go. We cannot judge it yet, so do not sign it unless you know exactly why you are asked." }
      : /Witness/.test(name)
        ? { type: "typed", name: name, warn: "This signature gives permission over a token and carries a second order inside it. We cannot read that order yet, so do not sign it unless you started it yourself." }
        : { type: "typed", name: name };
    if (!shape || !isAddress(contract) || (given(dom.chainId) && chainNumber(dom.chainId) === null)) return none;
    function result(signature, to, data, from) {
      return { type: "transaction", to: to, data: data, value: "0", chainId: chainNumber(dom.chainId), from: isAddress(from) ? from : "", signature: signature };
    }
    if (/^(Transfer|Receive)WithAuthorization$/.test(name)) {
      var paid = shape === MOVES && onlyThese(m, MOVES) && isAddress(m.to) ? wholeNumber(m.value) : null;
      return paid !== null && BigInt(paid) <= BigInt(MAX_UINT) ? result("payment", contract, call("0xa9059cbb", m.to, paid), m.from) : none;
    }
    var known = (Object.prototype.hasOwnProperty.call(KNOWN, name) ? KNOWN[name] : []).filter(function (k) { return k.is === shape; })[0];
    if (!known || !onlyThese(m, known.is)) return none;
    var token = contract, spender, amount, from = "";
    if (known.permit2) {
      var p = m[known.inner[0]];
      if (contract.toLowerCase() !== PERMIT2 || shapeOf(d.types, known.inner[1]) !== known.inner[2] || !onlyThese(p, known.inner[2])) return none;
      token = p.token; spender = m.spender; amount = p.amount;
    } else { var r = known.read(m); spender = r[0]; amount = r[1]; from = r[2]; }
    amount = wholeNumber(amount);
    if (!isAddress(token) || !isAddress(spender) || amount === null || BigInt(amount) > BigInt(MAX_UINT)) return none;
    if (BigInt(amount) >= NO_LIMIT) amount = MAX_UINT;
    return result("approval", token, call("0x095ea7b3", spender, amount), from);
  }

  function signIn(text) {
    if (HIDDEN.test(text)) return unknown("This sign-in message contains invisible characters. An honest site has no reason to put them there. Do not sign it.");
    // A one-time code may be 64 hex characters long, so those two lines are
    // left out of the search for keys.
    var why = secretIn(text.replace(/^[ \t]*(Nonce|Request ID):.*$/gim, ""));
    return why ? secret(why) : { type: "signin", message: text, domain: (text.match(/^[ \t]*(\S+)[ \t]+wants you to sign in/im) || [])[1] || "" };
  }
  var SIGN_IN = /wants you to sign in with your/i;

  // personal_sign carries its text as hex. Read it, then look again.
  function signedMessage(params) {
    var hex = params.filter(function (p) { return typeof p === "string" && !ADDRESS.test(p); })[0] || "", text = hex;
    if (/^0x([0-9a-f]{2})+$/i.test(hex)) {
      try { text = decodeURIComponent(hex.slice(2).replace(/../g, "%$&")); } catch (e) { return { type: "message" }; }
    }
    return SIGN_IN.test(text) ? signIn(text.trim()) : { type: "message" };
  }

  function fromJson(v) {
    if (Array.isArray(v)) return v.length === 1 ? fromJson(v[0]) : unknown("This is a list. Paste one request at a time.");
    if (!v || typeof v !== "object") return unknown();
    if (typeof v.method === "string" && Array.isArray(v.params)) {
      var first = v.params[0];
      if (/^eth_(sendTransaction|signTransaction)$/.test(v.method)) return first && typeof first === "object" ? transaction(first, v.chainId, true) : unknown();
      if (/^eth_signTypedData/.test(v.method)) {
        var td = v.params.filter(function (p) { return !isAddress(p); })[0];
        try { if (typeof td === "string") td = JSON.parse(td); } catch (e) { td = null; }
        return td && typeof td === "object" ? typedData(td) : { type: "typed", name: "" };
      }
      if (v.method === "personal_sign") return signedMessage(v.params);
      if (v.method === "eth_sign") return { type: "blind" };
      if (v.method === "eth_sendRawTransaction") return { type: "signed" };
      if (v.method === "wallet_sendCalls" && first && Array.isArray(first.calls)) {
        if (first.calls.length !== 1) return unknown("This request holds " + first.calls.length + " transactions in one. Paste them one at a time, each from its first bracket to its last.");
        var only = first.calls[0];
        return only && typeof only === "object" ? transaction(Object.assign({}, only, given(first.from) ? { from: first.from } : {}), first.chainId, true) : unknown();
      }
      return unknown();
    }
    if (v.types && v.primaryType) return typedData(v);
    if (v.kind === "transaction") {
      var tx = Object.assign({}, v), rules = v.policy != null || v.expected != null;
      delete tx.kind; delete tx.policy; delete tx.expected;
      var out = transaction(tx);
      if (rules && out.type === "transaction") out.rulesIgnored = true;
      return out;
    }
    if (v.kind === "sign-in") return v.signIn && typeof v.signIn.message === "string" ? signIn(v.signIn.message.trim()) : unknown();
    if (v.kind === "payment") {
      if (!v.payment || typeof v.payment !== "object" || Array.isArray(v.payment)) return unknown("There is no payment in this request.");
      var asked = { type: "request", kind: "payment", body: { kind: "payment", payment: v.payment } };
      if (v.policy != null || v.expected != null) asked.rulesIgnored = true;
      return asked;
    }
    if (Array.isArray(v.accepts) || (v.paymentRequired && Array.isArray(v.paymentRequired.accepts))) return { type: "challenge", body: { challenge: v } };
    if (v.payTo && v.network) return { type: "challenge", body: { challenge: { x402Version: 1, accepts: [v] } } };
    if (v.to || v.data || v.input) return transaction(v);
    return unknown();
  }

  function base64Json(text) {
    try {
      return JSON.parse(root.atob(text.replace(/-/g, "+").replace(/_/g, "/")));
    } catch (e) { return null; }
  }

  // Solana addresses are exactly 32 bytes. A Bitcoin address is not.
  function base58Bytes(text) {
    var n = 0n, abc = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    for (var i = 0; i < text.length; i++) { var at = abc.indexOf(text[i]); if (at < 0) return -1; n = n * 58n + BigInt(at); }
    return Math.ceil(n.toString(16).length / 2) * (n ? 1 : 0) + text.match(/^1*/)[0].length;
  }

  function link(text) {
    var url;
    try { url = new URL(text); } catch (e) { return unknown("This link is not complete."); }
    if (EXPLORER.test(url.hostname) && /\/tx\//.test(url.pathname)) return { type: "past" };
    if (url.username || url.password) return secret("login");
    var why = secretIn(text) || secretIn(text.replace(/[+._/=&?-]+/g, " "));
    if (why) return secret(why);
    if (TOKEN_SITE.test(url.hostname)) return { type: "token", q: text };
    if (EXPLORER.test(url.hostname)) {
      var a = url.pathname.match(/\/address\/(0x[0-9a-fA-F]{40})(?:\/|$)/);
      return a ? { type: "address", address: a[1] } : { type: "token", q: text };
    }
    return { type: "url", url: text };
  }

  function detect(input) {
    try {
      return String(input == null ? "" : input).length > 100000
        ? unknown("This is too long to be one request. Paste only the part your wallet shows.")
        : read(input);
    } catch (e) { return unknown("We could not read this. Do not sign it until you know what it is."); }
  }

  function read(input) {
    var text = clean(input), raw = String(input == null ? "" : input).trim();
    if (!text) return { type: "empty" };
    var one = !/\s/.test(text);

    if (/^[[{]/.test(text)) {
      var parsed;
      try { parsed = JSON.parse(raw); } catch (e) {
        var torn = secretIn(text) || (/(private.?key|mnemonic|seed.?phrase|secret.?key)["']?\s*[:=]/i.test(text) ? "key" : "");
        return torn ? secret(torn) : unknown("This looks like a request with a piece missing. Copy all of it, from the first bracket to the last.");
      }
      // Signature requests are full of 32-byte values and are never sent as
      // they are, so there only the names and words can give a secret away.
      var typed = parsed && ((parsed.types && parsed.primaryType) || /^(eth_|personal_|wallet_)/.test(String(parsed.method)));
      var inside = secretInside(parsed, "", typed);
      if (inside) return secret(inside);
      return plainNames(parsed) && !repeatedName(raw) ? fromJson(parsed) : unknown("Two parts of this request have the same or a look-alike name, so it can be read in two ways. That is a trick. Do not sign it.");
    }
    if (SIGN_IN.test(text)) return signIn(raw);

    if (one && /^https?:\/\//i.test(text)) return link(text);
    // Token names that contain 64 characters of their own: Sui, Aptos and TON.
    if (/^0x[0-9a-fA-F]+::\w+::\w+$/.test(text) || /^(-1|0):[0-9a-fA-F]{64}$/.test(text) || /^[EUk0]Q[A-Za-z0-9_-]{46}$/.test(text)) return { type: "token", q: text };

    var why = secretIn(text);
    if (why) return secret(why);

    if (one && /^0x/i.test(text)) {
      if (ADDRESS.test(text)) return { type: "address", address: text };
      if (/^0x[0-9a-fA-F]{8,}$/.test(text)) {
        // A key copied a little short or long. Real data is 8 characters plus
        // blocks of 64, so nothing honest has this length.
        if (text.length > 54 && text.length < 74) return secret("hash");
        if (/^0x(0[1-4])?f[89ab]/i.test(text) && (text.length - 10) % 64 !== 0) return { type: "signed" };
        return text.length % 2 ? unknown("The data is cut off. Copy all of it.") : { type: "calldata", data: text };
      }
      return unknown("An address is 0x followed by 40 characters. This one is " + (text.length - 2) + ".");
    }
    if (/^wc:/i.test(text)) return unknown("This is a code that connects your wallet to a site. Keep it to yourself: we cannot check it. Paste what the site asks you to sign.");
    if (/^(ethereum|solana|bitcoin|lightning):/i.test(text)) return unknown("This is a pay link for a wallet app. Open it in your wallet, stop before you confirm, and paste what the wallet shows.");
    if (/^(bc1[0-9a-z]{20,}|[13][1-9A-HJ-NP-Za-km-z]{25,34})$/.test(text) && base58Bytes(text) !== 32) return unknown("This looks like a Bitcoin address. We do not check Bitcoin.");
    if (/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(text)) return { type: "token", q: text };
    if (one && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(text)) return base58Bytes(text) === 32 ? { type: "token", q: text } : unknown("This is not a complete Solana address.");
    if (one && text.length >= 60 && /^[A-Za-z0-9+/=_-]+$/.test(text)) {
      var h = base64Json(text), hidden = h && secretInside(h, "");
      if (hidden) return secret(hidden);
      if (h && Array.isArray(h.accepts)) return { type: "challenge", body: { header: text } };
    }
    if (one && /^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?([/?]\S*)?$/i.test(text)) {
      if (/\.eth$/i.test(text)) return unknown("This is a wallet name. Paste the address behind it, 0x and 40 characters.");
      return link("https://" + text);
    }

    var addresses = text.match(/0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/g) || [];
    if (addresses.length === 1 && text.length < 160 && !/https?:/i.test(text)) return { type: "address", address: addresses[0] };
    if (addresses.length > 1) return unknown("There is more than one address here. Paste one, and we will ask what it is.");
    if (/\bhttps?:\/\/\S+/i.test(text) && text.length < 400) return unknown("Paste only the link, without the words around it.");
    return unknown();
  }

  root.v402detect = detect;
  root.v402secret = secretInside;
})(typeof window === "undefined" ? globalThis : window);
