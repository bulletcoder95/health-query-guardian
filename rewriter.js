// Local heuristics can miss identifiers and precise values or overmatch; this is not an anonymizer.
const HealthRewriter = (() => {
  function ageGroup(age) {
    const years = Number(age);
    if (years < 13) return 'a child';
    if (years < 18) return 'a teenager';
    if (years >= 65) return 'an older adult';
    return 'an adult';
  }

  return {
    rewrite(query) {
      if (typeof query !== 'string') return '';

      return query
        // Contact information and US ZIP codes. Bare five-digit numbers need location context.
        .replace(/\b[A-Z0-9.!#$%&'*+\/=?^_`{|}~-]+@[A-Z0-9](?:[A-Z0-9-]*[A-Z0-9])?(?:\.[A-Z0-9](?:[A-Z0-9-]*[A-Z0-9])?)+\b/gi, '[email]')
        .replace(/(?<![\w\d+])\+(?=(?:[ .()-]*\d){7,15}(?![ .()-]*\d))\d{1,3}(?:\s*\(0\))?(?:[ .-]?\d{1,4}){2,5}(?![\w\d])(?:\s*(?:ext\.?|x)\s*\d+\b)?/gi, '[phone]')
        .replace(/(?<![\w\d+])(?:\+1[ .-]?)?(?:\(\d{3}\)[ .-]?|\d{3}[ .-])\d{3}[ .-]\d{4}(?!\d)(?:\s*(?:ext\.?|x)\s*\d+\b)?/gi, '[phone]')
        .replace(/(?<![\w\d+])(?:\+1[ .-]?)?\d{10}(?!\d)(?:\s*(?:ext\.?|x)\s*\d+\b)?/gi, '[phone]')
        .replace(/\b(zip(?:\s*code)?|postal code)\s*(?:is\s*|:|=)?\s*\d{5}(?:-\d{4})?\b/gi, '$1 [ZIP]')
        .replace(/\b(in|near|from)\s+(\d{5}(?:-\d{4})?)\b/gi, '$1 [ZIP]')
        .replace(/\b\d{5}-\d{4}\b/g, '[ZIP]')
        // Preserve a useful age range while removing the exact age.
        .replace(/\b(?:I\s+am|I'm)\s+(\d{1,3})(?:\s+years? old)?\s+and\s+(?:I\s+)?have\b/gi, (_, age) => ageGroup(age) + ' who has')
        .replace(/\b(?:I\s+am|I'm)\s+(\d{1,3})\s+years? old\b/gi, (_, age) => ageGroup(age))
        .replace(/\b(?:I\s+am|I'm)\s+(\d{1,3})(?=\s+(?:and|with|but)\b|[,.!?]|$)/gi, (_, age) => ageGroup(age))
        .replace(/\bmy\s+(\d{1,3})[- ]year[- ]old\s+(?:son|daughter|child|brother|sister|mother|father|mom|dad|parent|wife|husband|spouse|partner)\b/gi, (_, age) => {
          const group = ageGroup(age);
          return group + (Number(age) < 18 ? ' in the family' : ' family member');
        })
        .replace(/\b(?:age|aged)\s*:?\s*(\d{1,3})(?:\s+years? old)?\b/gi, (_, age) => ageGroup(age))
        .replace(/\b(?:a\s+)?(\d{1,3})[- ]year[- ]old\b/gi, (_, age) => ageGroup(age))
        .replace(/\b(\d{1,3})\s+years? old\b/gi, (_, age) => ageGroup(age))
        // Dates, blood pressure ratios, and measurements with common units.
        .replace(/\b\d{4}-\d{1,2}-\d{1,2}\b|\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/g, '[date]')
        .replace(/\b(?:january|february|march|april|may|june|july|august|september|october|november|december)\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s+\d{4})?\b/gi, '[date]')
        .replace(/\b\d{2,3}\s*\/\s*\d{2,3}\s*(?:mm\s*hg)?\b/gi, '[blood pressure reading]')
        .replace(/\b\d\s*(?:(?:feet|foot|ft)(?![a-z])|')(?:\s*\d{1,2}\s*(?:(?:inches|inch|in)(?![a-z])|"))?/gi, '[measurement]')
        .replace(/\b\d+(?:\.\d+)?(?:\s*[-\u2013]\s*\d+(?:\.\d+)?)?\s*(?:mg\s*\/\s*dl|mmol\s*\/\s*l|mcg|\u00b5g|mg|grams?|g|kg|lbs?|pounds?|oz|ml|liters?|litres?|cm|mm\s*hg|bpm|degrees?\s*(?:celsius|fahrenheit|[cf])|\u00b0\s*[cf]|units?)\b/gi, '[measurement]')
        .replace(/\b\d+(?:\.\d+)?\s*%/g, '[percentage]')
        .replace(/\b(a1c|hba1c|glucose|blood sugar|cholesterol|creatinine|tsh|hemoglobin|haemoglobin|triglycerides|ferritin|bilirubin|potassium|sodium|calcium|platelet count|white blood cell count|red blood cell count|heart rate|pulse|temperature|weight|height)\s*(?:levels?\s*)?(?:is|was|of|:|=)?\s*[<>]?\s*\d+(?:\.\d+)?(?:\s*(?:[-\u2013]|to)\s*\d+(?:\.\d+)?)?\b/gi, '$1 [value]')
        // Replace explicit introductions and close relationships before pronouns.
        .replace(/\b[Mm]y name is\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?\s+and\s+I\s+have\b/g, 'a person has')
        .replace(/\b[Mm]y name is\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?\b/g, 'a person')
        .replace(/\bmy (?:mother|father|mom|dad|parent|wife|husband|spouse|partner|son|daughter|child|brother|sister|sibling)\b/gi, 'a family member')
        .replace(/\bI'm\b/gi, 'a person is')
        .replace(/\bI've\b/gi, 'a person has')
        .replace(/\bI'll\b/gi, 'a person will')
        .replace(/\bI'd\s+(?=been\b|had\b)/gi, 'a person had ')
        .replace(/\bI'd\b/gi, 'a person would')
        .replace(/\bI\s+am\b/gi, 'a person is')
        .replace(/\bI\s+have\b/gi, 'a person has')
        .replace(/\bI\s+(feel|take|need|suffer)\b/gi, (_, verb) => 'a person ' + verb.toLowerCase() + 's')
        .replace(/\bmyself\b/gi, 'themselves')
        .replace(/\bmy\b/gi, "a person's")
        .replace(/\bmine\b/gi, "a person's")
        .replace(/\bme\b/gi, 'a person')
        .replace(/\bI\b/g, 'a person');
    },
  };
})();
