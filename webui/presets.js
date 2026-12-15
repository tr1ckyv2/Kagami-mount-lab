// SPDX-License-Identifier: MIT
// Default rule sets derived from the three userspace rule managers.
// Property values: ZeroMount src/prop/table.rs (GENERAL).
export const GENERAL_BUILD_PROPERTIES = [
  { name: 'ro.debuggable', value: '0', flags: 0 },
  { name: 'ro.secure', value: '1', flags: 0 },
  { name: 'ro.build.type', value: 'user', flags: 0 },
  { name: 'ro.build.tags', value: 'release-keys', flags: 0 },
  { name: 'ro.boot.vbmeta.device_state', value: 'locked', flags: 0 },
  { name: 'ro.boot.verifiedbootstate', value: 'green', flags: 0 },
  { name: 'ro.boot.flash.locked', value: '1', flags: 0 },
  { name: 'ro.boot.veritymode', value: 'enforcing', flags: 0 },
  { name: 'ro.adb.secure', value: '1', flags: 0 },
  { name: 'ro.crypto.state', value: 'encrypted', flags: 0 },
  { name: 'ro.force.debuggable', value: '0', flags: 0 },
  { name: 'ro.kernel.qemu', value: '', flags: 0 },
  { name: 'ro.secureboot.lockstate', value: 'locked', flags: 0 },
  { name: 'ro.is_ever_orange', value: '0', flags: 0 },
  { name: 'ro.bootmode', value: 'normal', flags: 0 },
  { name: 'ro.bootimage.build.tags', value: 'release-keys', flags: 0 },
  { name: 'vendor.boot.vbmeta.device_state', value: 'locked', flags: 0 },
  { name: 'vendor.boot.verifiedbootstate', value: 'green', flags: 0 },
  { name: 'ro.boot.realme.lockstate', value: '1', flags: 0 },
  { name: 'ro.boot.realmebootstate', value: 'green', flags: 0 },
  { name: 'ro.boot.verifiedbooterror', value: '', flags: 0 },
  { name: 'ro.boot.veritymode.managed', value: 'yes', flags: 0 },
  { name: 'ro.boot.vbmeta.hash_alg', value: 'sha256', flags: 0 },
  { name: 'ro.boot.vbmeta.avb_version', value: '1.3', flags: 0 },
  { name: 'ro.boot.vbmeta.invalidate_on_error', value: 'yes', flags: 0 },
  { name: 'sys.oem_unlock_allowed', value: '0', flags: 0 },
  { name: 'ro.vendor.boot.warranty_bit', value: '0', flags: 0 },
  { name: 'ro.vendor.warranty_bit', value: '0', flags: 0 },
  { name: 'ro.boot.warranty_bit', value: '0', flags: 0 },
  { name: 'ro.warranty_bit', value: '0', flags: 0 },
];

// Root detector packages and glob patterns: NoMount-Suite src/presets.rs.
export const DETECTOR_PACKAGES = [
  'com.reveny.nativecheck',
  'icu.nullptr.nativetest',
  'io.github.rabehx.securify',
  'com.zhenxi.hunter',
  'io.github.vvb2060.mahoshojo',
  'io.github.huskydg.memorydetector',
  'org.akanework.checker',
  'icu.nullptr.applistdetector',
  'com.byxiaorun.detector',
  'com.kimchangyoun.rootbeerFresh.sample',
  'com.androidfung.drminfo',
  'com.kikyps.crackme',
  'org.matrix.demo',
  'com.rem01gaming.disclosure',
  'luna.safe.luna',
  'com.AndroLua',
  'com.detect.mt',
  'io.liankong.riskdetector',
  'com.suisho.rc',
  'com.ahmed.security_tester',
  'id.my.pjm.qbcd_okr_dvii',
  'wu.Zygisk.Detector',
  'com.atominvention.rootchecker',
  'com.joeykrim.rootcheck',
  'com.longz.detector',
  'com.anycheck.app',
  'by.sheerboy.femboydetector',
  'com.lingqing.detector',
  'com.android.nativetest',
  'com.youhu.laifu',
  'wu.Rookie.Detector',
  'com.fkjc.zcro',
  'wu.keyChain.test',
  'at.persie0.root_detection_app',
  'at.austriao.fake_gps_detector_app',
  'io.ngankbakaa.lineage.detector',
  'com.dexprotector.detector.envchecks',
  'krypton.tbsafetychecker',
  'gr.nikolasspyr.integritycheck',
  'com.henrikherzig.playintegritychecker',
  'com.thend.integritychecker',
  'com.flinkapps.safteynet',
  'com.bryancandi.knoxcheck',
];
export const DETECTOR_PATTERNS = [
  'me.garfieldhan.*',
  '*chunqiu*',
  '*chuqniu*',
  '*.duckdetector',
  '*.keyattestation',
];

const patternRegex = (pattern) => new RegExp(`^${pattern
  .replace(/[|\\{}()[\]^$+?.]/g, '\\$&')
  .replace(/\*/g, '.*')}$`);
const detectorRegexes = [
  ...DETECTOR_PACKAGES.map(patternRegex),
  ...DETECTOR_PATTERNS.map(patternRegex),
];

export function isDetectorPackage(name) {
  return typeof name === 'string' && detectorRegexes.some((regex) => regex.test(name));
}
