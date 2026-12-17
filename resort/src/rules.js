/**
 * rules.js — material taxonomy and the rule engine that turns an ImageNet
 * class label into a Korean household-waste decision.
 *
 * The mapping is deliberately conservative: when a label cannot be tied to a
 * single material with confidence (for example "bottle" may be glass or PET),
 * the rule points at the safest handling instruction and the UI asks the user
 * to confirm the material.
 */
(function (global) {
  "use strict";

  /** Bin types understood by the UI (color + label). */
  const BINS = {
    recycle: { key: "recycle", emoji: "♻️", label: "재활용 수거함", hint: "비우기 → 헹구기 → 분리하기 → 섞지 않기" },
    general: { key: "general", emoji: "🗑️", label: "일반 종량제 봉투", hint: "재질이 섞였거나 오염이 심하면 일반 쓰레기로" },
    organic: { key: "organic", emoji: "🥬", label: "음식물 쓰레기통", hint: "물기 빼기 · 이물질(비닐·뼈·씨) 분리" },
    hazard: { key: "hazard", emoji: "⚠️", label: "전용 수거함 · 주민센터", hint: "폐건전지·형광등·소형 전자제품은 전용 수거함" }
  };

  /**
   * MATERIALS: category key -> display data + the concrete steps a household
   * follows for that material under Korea's separate-collection scheme.
   * `ambiguous: true` means the label alone cannot settle the material, so the
   * UI should offer the manual chooser.
   */
  const MATERIALS = {
    pet: {
      label: "페트(PET) · 투명 플라스틱",
      bin: "recycle",
      steps: [
        "내용물을 비우고 물로 헹궈 주세요.",
        "라벨과 뚜껑을 떼어 각각 배출하세요 (뚜껑은 따로 모아 배출).",
        "찌그러뜨려 부피를 줄인 뒤 투명 페트 수거함에 넣으세요."
      ]
    },
    plastic: {
      label: "플라스틱 (PE·PP·PS 등)",
      bin: "recycle",
      steps: [
        "내용물을 비우고 헹군 뒤 완전히 말려 주세요.",
        "라벨·이물질을 제거하고 재질 표시(PP·PE·PS)를 확인하세요.",
        "재질 표시가 없거나 색이 섞인 용기는 일반 종량제 봉투로 배출하세요."
      ]
    },
    vinyl: {
      label: "비닐류",
      bin: "recycle",
      steps: [
        "내용물을 비우고 물로 헹궈 주세요.",
        "이물질이 묻었으면 닦아서 말리세요.",
        "투명 비닐만 비닐류 수거함에 넣고, 오염된 비닐은 일반 쓰레기로 배출하세요."
      ]
    },
    glass: {
      label: "유리병",
      bin: "recycle",
      steps: [
        "뚜껑을 제거하고 내용물을 비워 주세요.",
        "물로 헹군 뒤 병 안에 물이 남지 않게 말리세요.",
        "깨진 유리는 종이에 싸서 일반 쓰레기로, 색상별(투명·갈색·녹색)로 구분 배출하세요."
      ]
    },
    paper: {
      label: "종이 · 종이팩",
      bin: "recycle",
      steps: [
        "테이프·비닐 코팅·이물질을 제거하세요.",
        "종이팩(우유·주스)은 물로 헹구고 펼쳐서 말린 뒤 종이팩 수거함에 넣으세요.",
        "기름때가 밴 종이(피자 상자 등)는 일반 쓰레기로 배출하세요."
      ]
    },
    metal: {
      label: "금속 · 캔",
      bin: "recycle",
      steps: [
        "내용물을 비우고 물로 헹궈 주세요.",
        "캔은 찌그러뜨려 배출하고, 뚜껑은 캔 안에 넣어 함께 버리세요.",
        "에어로졸 캔은 구멍을 뚫지 말고 '위험' 표시가 있으면 전용 수거함을 이용하세요."
      ]
    },
    ceramic: {
      label: "도자기 · 유리제품(컵·접시)",
      bin: "general",
      steps: [
        "깨지지 않게 신문지나 종이에 싸 주세요.",
        "재활용 수거함에 넣지 말고 일반 종량제 봉투로 배출하세요.",
        "조각이 날카로우면 '깨진 유리'라고 표시해 주세요."
      ]
    },
    textile: {
      label: "의류 · 섬유",
      bin: "recycle",
      steps: [
        "입을 수 있는 옷은 헌옷 수거함에 넣어 주세요.",
        "젖은 옷은 말린 뒤, 오염이 심한 옷은 일반 쓰레기로 배출하세요.",
        "신발은 끈을 묶어 한 켤레 단위로 배출하세요."
      ]
    },
    ewaste: {
      label: "소형 전자제품 · 배터리",
      bin: "hazard",
      steps: [
        "폐건전지·폐형광등은 주민센터나 전용 수거함에 넣어 주세요.",
        "소형 전자제품(케이블·충전기·이어폰)은 전자제품 수거함이나 주민센터로 가져가세요.",
        "리튬배터리가 부풀었으면 일반 쓰레기에 버리지 말고 분리수거함에 넣으세요."
      ]
    },
    organic: {
      label: "음식물 · 유기물",
      bin: "organic",
      steps: [
        "비닐·스티커·씨·뼈 같은 이물질을 분리하세요.",
        "물기를 최대한 빼고 배출하세요.",
        "음식물 쓰레기 통에 넣을 수 없는 품목(조개껍데기·복숭아씨 등)은 일반 쓰레기로 배출하세요."
      ]
    },
    wood: {
      label: "목재 · 나무",
      bin: "general",
      steps: [
        "못·나사 같은 금속을 제거하세요.",
        "크기가 크면 잘라서 배출하고, 대형 생활폐기물은 지자체에 신고 후 배출하세요.",
        "가구류는 대형폐기물 신고 대상입니다."
      ]
    },
    general: {
      label: "재질 확인 어려움",
      bin: "general",
      steps: [
        "재질 표시(PP·PET·PS, 종이, 유리 등)를 먼저 확인하세요.",
        "여러 재질이 붙어 있고 분리가 어렵다면 일반 종량제 봉투로 배출하세요.",
        "한 번 더 확인하고 싶다면 관할 지자체 분리배출 안내를 참고하세요."
      ]
    }
  };

  /**
   * ORDERED rules. Each rule: { re: RegExp, category, ambiguous? }.
   * Applied to lower-cased ImageNet class labels. First match wins, so more
   * specific rules sit above broader ones.
   */
  const RULES = [
    // electronics / batteries first (hazard handling)
    { re: /(laptop|notebook computer|desktop computer|computer keyboard|monitor|screen|television|cellular telephone|cellphone|ipod|remote control|joystick|modem|router|hard disc|cd player|dvd player|audio player|speaker|headphone|earphone|power drill|electric fan|microwave|toaster|refrigerator|washer|dishwasher|hair dryer|iron\b|calculator|digital watch|digital clock|camera|lens|projector|cassette|floppy|mouse\b)/, category: "ewaste" },
    { re: /(battery|power pack)/, category: "ewaste" },

    // organic
    { re: /(banana|orange|lemon|fig|pineapple|strawberry|apple|pear|peach|grape|pomegranate|jackfruit|custard apple|broccoli|cauliflower|cabbage|head cabbage|cucumber|artichoke|bell pepper|zucchini|spaghetti squash|acorn squash|butternut squash|mushroom|agaric|corn|ear\b|carbonara|guacamole|burrito|pretzel|bagel|dough|meat loaf|hot pot|hotdog|french loaf|loaf|consomme|trifle|ice cream|ice lolly|chocolate sauce|cheeseburger|eggnog|espresso)/, category: "organic" },

    // paper / cartons
    { re: /(carton|packet|envelope|paper towel|toilet tissue|binder|book jacket|comic book|notebook|menu|newspaper|web site|crossword|notepad|bath towel|handkerchief|tissue)/, category: "paper" },
    { re: /(toilet seat|paper)/, category: "paper", ambiguous: true },

    // glass
    { re: /(wine bottle|beer bottle|whiskey jug|jug|jar|vase|goblet|beaker|measuring cup|milk can)/, category: "glass", ambiguous: true },

    // single-use drink bottles are PET by default in Korea; still confirmable
    { re: /(water bottle|pop bottle|soda bottle|pill bottle|water jug)/, category: "pet" },
    { re: /(cork|wine)/, category: "general" },

    // metal
    { re: /(can opener|ashcan|tin can|oilcan|kettle|saucepan|frying pan|wok|pot\b|caldron|ladle|spatula|screwdriver|wrench|hammer|nail\b|safety pin|key\b|padlock|chain|hook|buckle|thimble|mousetrap|barbecue|grill)/, category: "metal" },

    // plastic (containers and film)
    { re: /(plastic bag|shower cap|hair spray|sunscreen|lotion|soap dispenser|water jug|beer glass|measuring cup|tub|bucket|pail|basket|hamper|washbasin|bathtub|bottlecap|cap\b|nipple|syringe|swab|barrette|combs?)/, category: "plastic" },
    { re: /(bag|packaging|wrapping|container|cup\b|mug\b)/, category: "plastic", ambiguous: true },
    { re: /(mug|coffee mug|cup|teapot|pitcher|plate|dish|bowl|flowerpot|pottery|vase)/, category: "ceramic", ambiguous: true },

    // textiles / shoes
    { re: /(jersey|sweatshirt|cardigan|suit|miniskirt|jean|trouser|swimming trunk|sock|stocking|brassiere|gown|kimono|abaya|apron|lab coat|fur coat|sari|poncho|cloak|wig|feather boa|scarf|umbrella|shoe|sandal|clog|loafer|running shoe|cowboy boot|boot|sneaker|mitten|glove|hat|cap\b|helmet|belt|backpack|purse|wallet|handkerchief|towel|blanket|quilt|pillow|sleeping bag)/, category: "textile" },

    // wood / furniture
    { re: /(wooden spoon|table|desk|chair|rocking chair|bookcase|wardrobe|chest|cabinet|filing|dresser|cradle|bench|sofa|studio couch|armchair|piano|drum|violin|cello|acoustic guitar|electric guitar|banjo|harp|maraca|chime|wood|tree|log)/, category: "wood" },

    // food packaging that is actually cleanable metal/glass gets caught above;
    { re: /(crate|barrel|cask|tub)/, category: "wood", ambiguous: true }
  ];

  const categoryFor = (className) => {
    const name = String(className || "").toLowerCase();
    for (const rule of RULES) {
      if (rule.re.test(name)) {
        return { category: rule.category, ambiguous: Boolean(rule.ambiguous) };
      }
    }
    return { category: "general", ambiguous: true };
  };

  /** Prompt words used to ask the user to confirm a material. */
  const MANUAL_CHOICES = ["pet", "plastic", "vinyl", "glass", "paper", "metal", "ceramic", "textile", "ewaste", "organic", "wood", "general"];

  global.ReSortRules = { BINS, MATERIALS, MANUAL_CHOICES, categoryFor };
})(window);
