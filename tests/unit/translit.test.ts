import { describe, expect, test } from 'vitest';
import { fromRoman as fr, convert as cv, toRoman, scriptOf, detect } from '../../src/shared/translit';

// Unicode spells some letters two ways (क़ = क + ़): compare in one form.
const n = (x: string) => x.normalize('NFC');
const fromRoman = (t: string, s: Parameters<typeof fr>[1]) => n(fr(t, s));
const convert = (t: string, s: Parameters<typeof cv>[1]) => n(cv(t, s));

describe('Roman letters to Indian scripts', () => {
  test('Hindi: casual and ITRANS spellings', () => {
    expect(fromRoman('namaste', 'deva')).toBe(n('नमस्ते'));
    expect(fromRoman('bhaarat', 'deva')).toBe(n('भारत'));
    expect(fromRoman('kRiShNa', 'deva')).toBe(n('कृष्ण'));
    expect(fromRoman('anna', 'deva')).toBe(n('अन्न'));
    expect(fromRoman('sambhav', 'deva')).toBe(n('संभव'));
    expect(fromRoman('jagat.h', 'deva')).toBe(n('जगत्'));
    expect(fromRoman('GYaan', 'deva')).toBe(n('ज्ञान'));
    expect(fromRoman('OM shaanti', 'deva')).toBe(n('ॐ शांति'));
    expect(fromRoman('qilaa', 'deva')).toBe(n('क़िला'));
    expect(fromRoman('{OpenExhibit} meM svaagat hai | dhanyavaad ||', 'deva')).toBe(n('OpenExhibit में स्वागत है । धन्यवाद ॥'));
  });
  test('southern scripts: short e and o, final virama, Tamil nasals, Malayalam chillus', () => {
    expect(fromRoman('bengaLUru', 'knda')).toBe(n('ಬೆಂಗಳೂರು'));
    expect(fromRoman('namaskaara', 'knda')).toBe(n('ನಮಸ್ಕಾರ'));
    expect(fromRoman('telugu', 'telu')).toBe(n('తెలుగు'));
    expect(fromRoman('tamizh', 'taml')).toBe(n('தமிழ்'));
    expect(fromRoman('vaNakkam', 'taml')).toBe(n('வணக்கம்'));
    expect(fromRoman('panku', 'taml')).toBe(n('பங்கு'));
    expect(fromRoman('kEraLam', 'mlym')).toBe(n('കേരളം'));
    expect(fromRoman('avan', 'mlym')).toBe(n('അവൻ'));
  });
  test('other northern scripts', () => {
    expect(fromRoman('vande maataram', 'beng')).toBe(n('বন্দে মাতরম'));
    expect(fromRoman('sat shrii akaal', 'guru')).toBe(n('ਸਤ ਸ਼੍ਰੀ ਅਕਾਲ'));
    expect(fromRoman('gujaraat', 'gujr')).toBe(n('ગુજરાત'));
  });
});

describe('script to script and to Roman', () => {
  test('converts between scripts, with stand-ins for missing letters', () => {
    expect(convert('नमस्ते भारत', 'knda')).toBe(n('ನಮಸ್ತೇ ಭಾರತ'));
    expect(convert('नमस्ते भारत', 'taml')).toBe(n('நமஸ்தே பாரத'));
    expect(convert('ಬೆಂಗಳೂರು', 'deva')).toBe(n('बेंगळूरु'));
    expect(convert('അവൻ', 'deva')).toBe(n('अवन्'));
    expect(convert('विज्ञान', 'beng')).toBe(n('বিজ্ঞান'));
    expect(convert('Museum 2026: विज्ञान।', 'gujr')).toBe(n('Museum 2026: વિજ્ઞાન।'));
  });
  test('IAST, ISO 15919 and plain Roman', () => {
    expect(toRoman('नमस्ते भारत')).toBe(n('namaste bhārata'));
    expect(toRoman('नमस्ते भारत', 'plain')).toBe(n('namaste bhaarat'));
    expect(toRoman('विज्ञान केंद्र', 'plain')).toBe(n('vigyaan kendra'));
    expect(toRoman('ವಿಜ್ಞಾನ', 'plain')).toBe(n('vijnaana'));
    expect(toRoman('संभव', 'plain')).toBe(n('sambhav'));
    expect(toRoman('ಕೇರಳಂ', 'plain')).toBe(n('keralam'));
    expect(toRoman('ಬೆಂಗಳೂರು', 'iso')).toBe(n('beṁgaḷūru'));
    expect(toRoman('கேரளம்', 'iso')).toBe(n('kēraḷam'));
    expect(toRoman('तमिऴ्')).toBe(n('tamiḻ'));
    expect(toRoman('क़िला')).toBe(n('qilā'));
  });
  test('languages and detection', () => {
    expect(scriptOf('hi')).toBe(n('deva'));
    expect(scriptOf('kn-IN')).toBe(n('knda'));
    expect(scriptOf('en')).toBeNull();
    expect(detect('Hello नमस्ते')).toBe(n('deva'));
    expect(detect('Hello')).toBeNull();
  });
});
