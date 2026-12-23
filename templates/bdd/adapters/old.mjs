// What only the old system needs and every feature shares, behind names the
// steps share with adapters/new.mjs: signing in, the date, reading the data
// (snapshot). Each function here has a twin of the same name in new.mjs that
// does the same on the new system.
//
// What one feature needs (how its test data gets in, how a step reads a row
// it stored) goes in adapters/old/<ID>.mjs, written like this file, with its
// twin in adapters/new/<ID>.mjs. A change here sends every feature back to
// the old run and the review; a change there only its own feature.
//
// The kit's steps call two of them when the scenarios use those steps:
// signIn({ page, context, user, secret }) for 「…」としてログインしている, and
// setNow(date) for 今日は … である (setNow(null) puts the date back).
//
// An adapter never imports ../support.mjs, which loads it: signIn gets secret()
// as an argument, other functions read process.env.NAME.
//
// Written with the first feature, before its business review, and part of the
// agreed tests of every feature afterwards.
export default {};
