// What only the old system needs, behind names the steps share with
// adapters/new.mjs: how test data gets in (a row in the test database, a
// file), and how a step reads what the system stored. Each function here has
// a twin of the same name in new.mjs that does the same on the new system.
//
// The kit's steps call two of them when the scenarios use those steps:
// signIn({ page, context, user }) for 「…」としてログインしている, and
// setNow(date) for 今日は … である (setNow(null) puts the date back).
//
// Written while the scenarios are made, before the business review, and part
// of the agreed tests afterwards.
export default {};
