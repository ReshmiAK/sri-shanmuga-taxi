// Tamil versions of the messages that customers and drivers see. An app sends "Accept-Language: ta" when the
// person has chosen Tamil; any message not listed here is shown in English. Wording needs a native speaker's review.
// "This trip is over N km. Please choose Outstation." is left in English on purpose: the customer app reads it to switch the trip type.
const EXACT = {
  'Wrong OTP': 'தவறான OTP',
  'OTP expired. Ask for a new one.': 'OTP காலாவதியானது. புதியதைக் கேளுங்கள்.',
  'Too many wrong attempts. Ask for a new OTP.': 'பல தவறான முயற்சிகள். புதிய OTP கேளுங்கள்.',
  'Too many wrong codes. Please call the office.': 'பல தவறான குறியீடுகள். அலுவலகத்தை அழைக்கவும்.',
  'Could not send the OTP right now. Please try again.': 'இப்போது OTP அனுப்ப முடியவில்லை. மீண்டும் முயற்சிக்கவும்.',
  'Please log in': 'தயவுசெய்து உள்நுழையவும்',
  'Session expired, please log in again': 'அமர்வு முடிந்தது, மீண்டும் உள்நுழையவும்',
  'Account not available': 'கணக்கு கிடைக்கவில்லை',
  'No account found': 'கணக்கு எதுவும் இல்லை',
  'No account found for this number': 'இந்த எண்ணுக்கு கணக்கு இல்லை',
  'Not allowed': 'அனுமதி இல்லை',
  'This account is blocked. Please call the office.': 'இந்த கணக்கு தடுக்கப்பட்டுள்ளது. அலுவலகத்தை அழைக்கவும்.',
  'Enter your name to register': 'பதிவு செய்ய உங்கள் பெயரை உள்ளிடவும்',
  'Please add your name first': 'முதலில் உங்கள் பெயரைச் சேர்க்கவும்',
  'This number belongs to a driver or office account. Please use the Sri Shanmuga Driver app.': 'இந்த எண் ஓட்டுநர் அல்லது அலுவலக கணக்கிற்கு உரியது. Sri Shanmuga Driver செயலியைப் பயன்படுத்தவும்.',
  'This number is not registered as a driver. Please call the office.': 'இந்த எண் ஓட்டுநராக பதிவு செய்யப்படவில்லை. அலுவலகத்தை அழைக்கவும்.',
  'Your account is not approved yet. Please call the office.': 'உங்கள் கணக்கு இன்னும் அங்கீகரிக்கப்படவில்லை. அலுவலகத்தை அழைக்கவும்.',
  'Your application was not accepted. Please call the office.': 'உங்கள் விண்ணப்பம் ஏற்கப்படவில்லை. அலுவலகத்தை அழைக்கவும்.',
  'Driver profile missing. Please call the office.': 'ஓட்டுநர் விவரம் இல்லை. அலுவலகத்தை அழைக்கவும்.',
  'You already have a ride in progress': 'உங்களுக்கு ஏற்கனவே ஒரு பயணம் நடந்துகொண்டிருக்கிறது',
  'Pickup time is in the past': 'ஏறும் நேரம் கடந்துவிட்டது',
  'No vehicles are set up yet. Please call the office.': 'வாகனங்கள் இன்னும் அமைக்கப்படவில்லை. அலுவலகத்தை அழைக்கவும்.',
  'Ride not found': 'பயணம் கிடைக்கவில்லை',
  'Not your ride': 'இது உங்கள் பயணம் அல்ல',
  'Cannot cancel after the trip has started': 'பயணம் தொடங்கிய பின் ரத்து செய்ய முடியாது',
  'This ride can no longer be cancelled': 'இந்த பயணத்தை இனி ரத்து செய்ய முடியாது',
  'This ride cannot be rated': 'இந்த பயணத்திற்கு மதிப்பீடு அளிக்க முடியாது',
  'This trip has ended, so it cannot be shared any more': 'பயணம் முடிந்தது, இனி பகிர முடியாது',
  'That driver is no longer available. Please choose another.': 'அந்த ஓட்டுநர் இப்போது இல்லை. வேறொருவரைத் தேர்ந்தெடுக்கவும்.',
  'That driver just got another request. Please choose someone else.': 'அந்த ஓட்டுநருக்கு வேறொரு கோரிக்கை வந்துவிட்டது. வேறொருவரைத் தேர்ந்தெடுக்கவும்.',
  'Driver not found or not approved': 'ஓட்டுநர் இல்லை அல்லது அங்கீகரிக்கப்படவில்லை',
  'This ride is no longer waiting for a driver': 'இந்த பயணம் இனி ஓட்டுநருக்காக காத்திருக்கவில்லை',
  'This ride is no longer available': 'இந்த பயணம் இனி கிடைக்காது',
  'This ride was already taken': 'இந்த பயணத்தை வேறொருவர் ஏற்றுவிட்டார்',
  'You are not available for rides': 'நீங்கள் பயணங்களுக்கு தயாராக இல்லை',
  'Finish your current ride first': 'முதலில் தற்போதைய பயணத்தை முடிக்கவும்',
  'Finish your current ride before going offline': 'ஆஃப்லைன் செல்லும் முன் தற்போதைய பயணத்தை முடிக்கவும்',
  'Finish or cancel your current ride first, then delete your account.': 'முதலில் தற்போதைய பயணத்தை முடிக்கவும் அல்லது ரத்து செய்யவும், பின்னர் கணக்கை நீக்கவும்.',
  'Wrong trip OTP. Ask the customer for the 4-digit code.': 'தவறான பயண OTP. வாடிக்கையாளரிடம் 4 இலக்க குறியீட்டைக் கேளுங்கள்.',
  'Cannot mark arrival for this ride': 'இந்த பயணத்திற்கு வருகையை குறிக்க முடியாது',
  'Cannot start this ride': 'இந்த பயணத்தைத் தொடங்க முடியாது',
  'Ride has not started': 'பயணம் இன்னும் தொடங்கவில்லை',
  'Ride already completed': 'பயணம் ஏற்கனவே முடிந்தது',
  'Extra charges are too high. Please call the office.': 'கூடுதல் கட்டணம் மிக அதிகம். அலுவலகத்தை அழைக்கவும்.',
  'Your details are locked because you are approved. Please call the office to change them.': 'நீங்கள் அங்கீகரிக்கப்பட்டதால் விவரங்கள் பூட்டப்பட்டுள்ளன. மாற்ற அலுவலகத்தை அழைக்கவும்.',
  'Your licence has expired. Enter the renewed expiry date.': 'உங்கள் உரிமம் காலாவதியாகிவிட்டது. புதுப்பித்த காலாவதி தேதியை உள்ளிடவும்.',
  'Send a JPG, PNG or PDF file': 'JPG, PNG அல்லது PDF கோப்பை அனுப்பவும்',
  'The file content does not match its type': 'கோப்பின் உள்ளடக்கம் அதன் வகையுடன் பொருந்தவில்லை',
  'File is too large (3 MB maximum)': 'கோப்பு மிகப் பெரியது (அதிகபட்சம் 3 MB)',
  'No photo': 'புகைப்படம் இல்லை',
  'Not uploaded yet': 'இன்னும் பதிவேற்றப்படவில்லை',
  'Something went wrong on our side': 'எங்கள் பக்கம் ஏதோ பிழை ஏற்பட்டது',
  'Not found': 'கிடைக்கவில்லை',
  'You are doing that too fast. Please wait a moment and try again.': 'நீங்கள் மிக வேகமாக செய்கிறீர்கள். சிறிது நேரம் காத்திருந்து மீண்டும் முயற்சிக்கவும்.',
  'You have cancelled several rides today. Please call the office to book.': 'இன்று பல பயணங்களை ரத்து செய்துள்ளீர்கள். புக் செய்ய அலுவலகத்தை அழைக்கவும்.',
  'You have booked several rides in the last hour. Please try again later or call the office.': 'கடந்த ஒரு மணி நேரத்தில் பல பயணங்களை புக் செய்துள்ளீர்கள். பின்னர் முயற்சிக்கவும் அல்லது அலுவலகத்தை அழைக்கவும்.',
  'Customer not found': 'வாடிக்கையாளர் கிடைக்கவில்லை',
  'Too many codes have been requested for this number. Please try again in an hour.': 'இந்த எண்ணுக்கு அதிக குறியீடுகள் கோரப்பட்டுள்ளன. ஒரு மணி நேரம் கழித்து மீண்டும் முயற்சிக்கவும்.',
  'Too many requests. Please wait a few minutes and try again.': 'மிக அதிக கோரிக்கைகள். சில நிமிடங்கள் காத்திருந்து மீண்டும் முயற்சிக்கவும்.',
  'Place search is busy. Please try again in a moment.': 'இட தேடல் இப்போது பிஸியாக உள்ளது. சிறிது நேரத்தில் மீண்டும் முயற்சிக்கவும்.',
  'Place search is temporarily unavailable. Please try again.': 'இட தேடல் தற்காலிகமாக கிடைக்கவில்லை. மீண்டும் முயற்சிக்கவும்.',
  'Too many searches. Please wait a moment.': 'மிக அதிக தேடல்கள். சிறிது நேரம் காத்திருக்கவும்.',
};

const PATTERNS = [
  [/^Please wait (\d+) seconds before asking for another OTP$/, (n) => `மற்றொரு OTP கேட்கும் முன் ${n} வினாடிகள் காத்திருக்கவும்`],
  [/^You can save up to (\d+) places\. Remove one first\.$/, (n) => `அதிகபட்சம் ${n} இடங்களை சேமிக்கலாம். முதலில் ஒன்றை நீக்கவும்.`],
];

function translate(message, acceptLanguage) {
  if (!/^\s*ta/i.test(acceptLanguage || '')) return message;
  if (EXACT[message]) return EXACT[message];
  for (const [re, fn] of PATTERNS) {
    const m = re.exec(message);
    if (m) return fn(...m.slice(1));
  }
  return message;
}

module.exports = { translate };
