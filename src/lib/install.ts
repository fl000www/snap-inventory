export type InstallPlatform =
  | "standalone"
  | "ios-safari-modern"
  | "ios-safari-legacy"
  | "ios-other-browser"
  | "ios-other-browser-legacy"
  | "ios-in-app"
  | "android"
  | "other";

export interface InstallContext {
  platform: InstallPlatform;
  /** iOS major version, when it can be read from the user agent. */
  iosVersion: number | null;
}

const IN_APP = /FBAN|FBAV|FB_IAB|Instagram|LinkedInApp|Line\/|GSA\/|Snapchat|Twitter|MicroMessenger|Pinterest/i;
const OTHER_IOS_BROWSER = /CriOS|FxiOS|EdgiOS|OPiOS|DuckDuckGo|YaBrowser/i;

/** iOS version from a user agent string. Safari 26 freezes the "OS 18_6" token, so prefer Safari's Version/N. */
export function iosVersionFromUA(ua: string): number | null {
  const safari = /Version\/(\d+)(?:\.\d+)*.*Safari/.exec(ua);
  if (safari) return Number(safari[1]);
  const os = /OS (\d+)[_.]\d+.*like Mac OS X/.exec(ua);
  return os ? Number(os[1]) : null;
}

export function detectInstallContext(nav: Navigator = navigator): InstallContext {
  const ua = nav.userAgent;
  const standalone =
    (nav as Navigator & { standalone?: boolean }).standalone === true ||
    (typeof window !== "undefined" && window.matchMedia?.("(display-mode: standalone)").matches === true);
  const ios = /iPad|iPhone|iPod/.test(ua) || (nav.platform === "MacIntel" && nav.maxTouchPoints > 1);
  const iosVersion = ios ? iosVersionFromUA(ua) : null;

  if (standalone) return { platform: "standalone", iosVersion };
  if (ios) {
    if (IN_APP.test(ua)) return { platform: "ios-in-app", iosVersion };
    if (OTHER_IOS_BROWSER.test(ua)) {
      // Chrome, Edge and Firefox on iOS can add Home Screen web apps only from iOS 16.4.
      const legacy = iosVersion != null && iosVersion < 17 && !/OS 16_([4-9]|\d{2})/.test(ua);
      return { platform: legacy ? "ios-other-browser-legacy" : "ios-other-browser", iosVersion };
    }
    if (!/Safari\//.test(ua)) return { platform: "ios-in-app", iosVersion };
    return { platform: iosVersion != null && iosVersion >= 26 ? "ios-safari-modern" : "ios-safari-legacy", iosVersion };
  }
  if (/Android/i.test(ua)) return { platform: "android", iosVersion };
  return { platform: "other", iosVersion };
}
