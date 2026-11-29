const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const context = vm.createContext({});
for (const file of ['detector.js', 'rewriter.js']) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), context, { filename: file });
}
const detector = vm.runInContext('HealthDetector', context);
const rewriter = vm.runInContext('HealthRewriter', context);

test('APIs are global lexical bindings, not global object properties', () => {
  assert.equal(typeof detector.detect, 'function');
  assert.equal(typeof rewriter.rewrite, 'function');
  assert.equal(Object.hasOwn(context, 'HealthDetector'), false);
  assert.equal(Object.hasOwn(context, 'HealthRewriter'), false);
  assert.equal(vm.runInContext('typeof window', context), 'undefined');
});

test('detects representative health queries case-insensitively', () => {
  for (const query of [
    'Type 2 DIABETES treatment', 'asthma and COPD', 'breast cancer prognosis',
    'I have a cold', 'my throat hurts', 'pain in my chest', 'fever and nausea',
    'shortness of breath', 'pregnancy and miscarriage', 'anxiety and panic attacks',
    'PTSD and suicidal thoughts', 'HIV and AIDS', 'is sertraline an antidepressant?',
    'side effects of metformin', 'ozempic', 'Advil dosage', 'diagnosed with a condition',
    'blood pressure results', 'BP 120/80', 'A1C and cholesterol', 'CBC lab results',
    'MRI scan', 'urinary tract infection',
  ]) {
    assert.equal(detector.detect(query), true, query);
  }
});

test('avoids common unrelated queries and partial-word matches', () => {
  for (const query of [
    '', 'cold weather tomorrow', 'cold brew coffee', 'the fluency of this text',
    'artificial intelligence aids programming', 'how to diagnose a network problem',
    'pain points in software', 'high pressure sales', 'apple pie recipe',
    'JavaScript array methods', 'concert ticket prices',
  ]) {
    assert.equal(detector.detect(query), false, query);
  }
});

test('detects additional conditions, symptoms, medicines and tests', () => {
  for (const query of [
    'symptoms of irritable bowel syndrome', 'sleep apnoea', 'atrial fibrillation',
    'ulcerative colitis', 'chronic kidney disease', 'gout treatment', 'long COVID',
    'shingles', 'postpartum depression', 'polycystic ovary syndrome',
    'heart palpitations', 'night sweats', 'blurred vision', 'burning when urinating',
    'swollen lymph nodes', 'unexplained bruising', 'blood in my stool',
    'naproxen', 'GABAPENTIN', 'amLODIPine', 'Eliquis', 'Wellbutrin', 'Viagra',
    'complete blood count', 'lipid panel', 'thyroid function test', 'urinalysis',
    'estimated glomerular filtration rate', 'ferritin', 'vitamin D levels', 'iron test',
  ]) {
    assert.equal(detector.detect(query), true, query);
  }
});

test('does not treat ambiguous new terms or substrings as health queries', () => {
  for (const query of [
    'iron cookware', 'potassium in fertilizer', 'the weight of a package',
    'temperature in Paris', 'protein powder pancakes', 'a vitamin advertisement',
    'the heart of the city', 'a sleeping cat', 'javascript map function',
    'singular and plural', 'crest orchestra', 'ferritinous rock', 'ibsens plays',
    'the results of the election', 'test a new microphone',
  ]) {
    assert.equal(detector.detect(query), false, query);
  }
});

test('handles non-string inputs without throwing', () => {
  for (const value of [undefined, null, 42, {}, []]) {
    assert.equal(detector.detect(value), false);
    assert.equal(rewriter.rewrite(value), '');
  }
});

test('generalizes first-person and family context', () => {
  assert.equal(rewriter.rewrite("I'm anxious about my test"), "a person is anxious about a person's test");
  assert.equal(rewriter.rewrite("I've had a headache"), 'a person has had a headache');
  assert.equal(rewriter.rewrite("I'd been diagnosed"), 'a person had been diagnosed');
  assert.equal(rewriter.rewrite('My mother has diabetes'), 'a family member has diabetes');
  assert.equal(rewriter.rewrite('My name is Jane Doe and I have asthma'), 'a person has asthma');
  assert.equal(rewriter.rewrite('I have a headache'), 'a person has a headache');
  assert.equal(rewriter.rewrite('I hurt myself'), 'a person hurt themselves');
});

test('generalizes precise ages while retaining broad age groups', () => {
  assert.equal(rewriter.rewrite("I'm 34 years old and have asthma"), 'an adult who has asthma');
  assert.equal(rewriter.rewrite('I am 72 and have diabetes'), 'an older adult who has diabetes');
  assert.equal(rewriter.rewrite('a 7-year-old with a fever'), 'a child with a fever');
  assert.equal(rewriter.rewrite('a 16 year old with a headache'), 'a teenager with a headache');
  assert.equal(rewriter.rewrite('my 8-year-old daughter has a fever'), 'a child in the family has a fever');
  assert.equal(rewriter.rewrite('age 42 with asthma'), 'an adult with asthma');
  assert.equal(rewriter.rewrite('aged 42 years old with asthma'), 'an adult with asthma');
});

test('generalizes dates, doses, lab values and blood pressure', () => {
  const cases = [
    ['test on 2025-03-04', 'test on [date]'],
    ['diagnosed 3/4/2024', 'diagnosed [date]'],
    ['appointment March 4, 2024', 'appointment [date]'],
    ['blood pressure 120/80 mmHg', 'blood pressure [blood pressure reading]'],
    ['take 10-20 mg daily', 'take [measurement] daily'],
    ['glucose 150 mg/dL', 'glucose [measurement]'],
    ['A1c 6.7%', 'A1c [percentage]'],
    ['creatinine is 1.2', 'creatinine [value]'],
    ['glucose 150-160', 'glucose [value]'],
    ['temperature 38 \u00b0C', 'temperature [measurement]'],
    ['height 5\'10" and weight 170 lbs', 'height [measurement] and weight [measurement]'],
    ['5 ft tall', '[measurement] tall'],
    ['heart rate is 105', 'heart rate [value]'],
    ['hemoglobin level: 11.2', 'hemoglobin [value]'],
    ['potassium > 5.2', 'potassium [value]'],
    ['triglycerides 150 to 200', 'triglycerides [value]'],
    ['height 170 cm', 'height [measurement]'],
  ];
  for (const [input, expected] of cases) {
    assert.equal(rewriter.rewrite(input), expected, input);
  }
});

test('generalizes contact details and US ZIP codes', () => {
  const cases = [
    ['email Jane.Doe+health@example.co.uk about asthma', 'email [email] about asthma'],
    ['call (415) 555-0123 ext. 456', 'call [phone]'],
    ['call +1 415-555-0123', 'call [phone]'],
    ['call 415.555.0123 or 4155550123', 'call [phone] or [phone]'],
    ['call +44 20 7946 0958', 'call [phone]'],
    ['call +44 123 456 7890', 'call [phone]'],
    ['call +44 (0)20 7946 0958', 'call [phone]'],
    ['call +14155550123', 'call [phone]'],
    ['ZIP code: 90210-1234', 'ZIP code [ZIP]'],
    ['zip 02138', 'zip [ZIP]'],
    ['doctor near 90210', 'doctor near [ZIP]'],
    ['doctor in 02138-1234', 'doctor in [ZIP]'],
    ['90210-1234', '[ZIP]'],
    ['email me at jane@example.com in 90210 about glucose 150',
      'email a person at [email] in [ZIP] about glucose [value]'],
  ];
  for (const [input, expected] of cases) {
    assert.equal(rewriter.rewrite(input), expected, input);
  }
});

test('preserves unrelated text and does not mutate substrings', () => {
  for (const query of [
    'cold weather tomorrow', 'migraine treatment', 'mime and iodine', '',
    'order 12345', 'version 12345678901', 'price 123.45', 'reference ABC4155550123',
    'email is not an address@example', 'visit example.com', 'the height of fashion', '5 ftp servers',
    'score +123',
  ]) {
    assert.equal(rewriter.rewrite(query), query);
  }
});
