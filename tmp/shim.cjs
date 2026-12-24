"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __commonJS = (cb, mod) => function __require() {
  return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
};
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// node_modules/strip-literal/node_modules/js-tokens/index.js
var require_js_tokens = __commonJS({
  "node_modules/strip-literal/node_modules/js-tokens/index.js"(exports2, module2) {
    var HashbangComment;
    var Identifier;
    var JSXIdentifier;
    var JSXPunctuator;
    var JSXString;
    var JSXText;
    var KeywordsWithExpressionAfter;
    var KeywordsWithNoLineTerminatorAfter;
    var LineTerminatorSequence;
    var MultiLineComment;
    var Newline;
    var NumericLiteral;
    var Punctuator;
    var RegularExpressionLiteral;
    var SingleLineComment;
    var StringLiteral;
    var Template;
    var TokensNotPrecedingObjectLiteral;
    var TokensPrecedingExpression;
    var WhiteSpace;
    var jsTokens2;
    RegularExpressionLiteral = /\/(?![*\/])(?:\[(?:[^\]\\\n\r\u2028\u2029]+|\\.)*\]?|[^\/[\\\n\r\u2028\u2029]+|\\.)*(\/[$_\u200C\u200D\p{ID_Continue}]*|\\)?/yu;
    Punctuator = /--|\+\+|=>|\.{3}|\??\.(?!\d)|(?:&&|\|\||\?\?|[+\-%&|^]|\*{1,2}|<{1,2}|>{1,3}|!=?|={1,2}|\/(?![\/*]))=?|[?~,:;[\](){}]/y;
    Identifier = /(\x23?)(?=[$_\p{ID_Start}\\])(?:[$_\u200C\u200D\p{ID_Continue}]+|\\u[\da-fA-F]{4}|\\u\{[\da-fA-F]+\})+/yu;
    StringLiteral = /(['"])(?:[^'"\\\n\r]+|(?!\1)['"]|\\(?:\r\n|[^]))*(\1)?/y;
    NumericLiteral = /(?:0[xX][\da-fA-F](?:_?[\da-fA-F])*|0[oO][0-7](?:_?[0-7])*|0[bB][01](?:_?[01])*)n?|0n|[1-9](?:_?\d)*n|(?:(?:0(?!\d)|0\d*[89]\d*|[1-9](?:_?\d)*)(?:\.(?:\d(?:_?\d)*)?)?|\.\d(?:_?\d)*)(?:[eE][+-]?\d(?:_?\d)*)?|0[0-7]+/y;
    Template = /[`}](?:[^`\\$]+|\\[^]|\$(?!\{))*(`|\$\{)?/y;
    WhiteSpace = /[\t\v\f\ufeff\p{Zs}]+/yu;
    LineTerminatorSequence = /\r?\n|[\r\u2028\u2029]/y;
    MultiLineComment = /\/\*(?:[^*]+|\*(?!\/))*(\*\/)?/y;
    SingleLineComment = /\/\/.*/y;
    HashbangComment = /^#!.*/;
    JSXPunctuator = /[<>.:={}]|\/(?![\/*])/y;
    JSXIdentifier = /[$_\p{ID_Start}][$_\u200C\u200D\p{ID_Continue}-]*/yu;
    JSXString = /(['"])(?:[^'"]+|(?!\1)['"])*(\1)?/y;
    JSXText = /[^<>{}]+/y;
    TokensPrecedingExpression = /^(?:[\/+-]|\.{3}|\?(?:InterpolationIn(?:JSX|Template)|NoLineTerminatorHere|NonExpressionParenEnd|UnaryIncDec))?$|[{}([,;<>=*%&|^!~?:]$/;
    TokensNotPrecedingObjectLiteral = /^(?:=>|[;\]){}]|else|\?(?:NoLineTerminatorHere|NonExpressionParenEnd))?$/;
    KeywordsWithExpressionAfter = /^(?:await|case|default|delete|do|else|instanceof|new|return|throw|typeof|void|yield)$/;
    KeywordsWithNoLineTerminatorAfter = /^(?:return|throw|yield)$/;
    Newline = RegExp(LineTerminatorSequence.source);
    module2.exports = jsTokens2 = function* (input, { jsx = false } = {}) {
      var braces, firstCodePoint, isExpression, lastIndex, lastSignificantToken, length, match, mode, nextLastIndex, nextLastSignificantToken, parenNesting, postfixIncDec, punctuator, stack;
      ({ length } = input);
      lastIndex = 0;
      lastSignificantToken = "";
      stack = [
        { tag: "JS" }
      ];
      braces = [];
      parenNesting = 0;
      postfixIncDec = false;
      if (match = HashbangComment.exec(input)) {
        yield {
          type: "HashbangComment",
          value: match[0]
        };
        lastIndex = match[0].length;
      }
      while (lastIndex < length) {
        mode = stack[stack.length - 1];
        switch (mode.tag) {
          case "JS":
          case "JSNonExpressionParen":
          case "InterpolationInTemplate":
          case "InterpolationInJSX":
            if (input[lastIndex] === "/" && (TokensPrecedingExpression.test(lastSignificantToken) || KeywordsWithExpressionAfter.test(lastSignificantToken))) {
              RegularExpressionLiteral.lastIndex = lastIndex;
              if (match = RegularExpressionLiteral.exec(input)) {
                lastIndex = RegularExpressionLiteral.lastIndex;
                lastSignificantToken = match[0];
                postfixIncDec = true;
                yield {
                  type: "RegularExpressionLiteral",
                  value: match[0],
                  closed: match[1] !== void 0 && match[1] !== "\\"
                };
                continue;
              }
            }
            Punctuator.lastIndex = lastIndex;
            if (match = Punctuator.exec(input)) {
              punctuator = match[0];
              nextLastIndex = Punctuator.lastIndex;
              nextLastSignificantToken = punctuator;
              switch (punctuator) {
                case "(":
                  if (lastSignificantToken === "?NonExpressionParenKeyword") {
                    stack.push({
                      tag: "JSNonExpressionParen",
                      nesting: parenNesting
                    });
                  }
                  parenNesting++;
                  postfixIncDec = false;
                  break;
                case ")":
                  parenNesting--;
                  postfixIncDec = true;
                  if (mode.tag === "JSNonExpressionParen" && parenNesting === mode.nesting) {
                    stack.pop();
                    nextLastSignificantToken = "?NonExpressionParenEnd";
                    postfixIncDec = false;
                  }
                  break;
                case "{":
                  Punctuator.lastIndex = 0;
                  isExpression = !TokensNotPrecedingObjectLiteral.test(lastSignificantToken) && (TokensPrecedingExpression.test(lastSignificantToken) || KeywordsWithExpressionAfter.test(lastSignificantToken));
                  braces.push(isExpression);
                  postfixIncDec = false;
                  break;
                case "}":
                  switch (mode.tag) {
                    case "InterpolationInTemplate":
                      if (braces.length === mode.nesting) {
                        Template.lastIndex = lastIndex;
                        match = Template.exec(input);
                        lastIndex = Template.lastIndex;
                        lastSignificantToken = match[0];
                        if (match[1] === "${") {
                          lastSignificantToken = "?InterpolationInTemplate";
                          postfixIncDec = false;
                          yield {
                            type: "TemplateMiddle",
                            value: match[0]
                          };
                        } else {
                          stack.pop();
                          postfixIncDec = true;
                          yield {
                            type: "TemplateTail",
                            value: match[0],
                            closed: match[1] === "`"
                          };
                        }
                        continue;
                      }
                      break;
                    case "InterpolationInJSX":
                      if (braces.length === mode.nesting) {
                        stack.pop();
                        lastIndex += 1;
                        lastSignificantToken = "}";
                        yield {
                          type: "JSXPunctuator",
                          value: "}"
                        };
                        continue;
                      }
                  }
                  postfixIncDec = braces.pop();
                  nextLastSignificantToken = postfixIncDec ? "?ExpressionBraceEnd" : "}";
                  break;
                case "]":
                  postfixIncDec = true;
                  break;
                case "++":
                case "--":
                  nextLastSignificantToken = postfixIncDec ? "?PostfixIncDec" : "?UnaryIncDec";
                  break;
                case "<":
                  if (jsx && (TokensPrecedingExpression.test(lastSignificantToken) || KeywordsWithExpressionAfter.test(lastSignificantToken))) {
                    stack.push({ tag: "JSXTag" });
                    lastIndex += 1;
                    lastSignificantToken = "<";
                    yield {
                      type: "JSXPunctuator",
                      value: punctuator
                    };
                    continue;
                  }
                  postfixIncDec = false;
                  break;
                default:
                  postfixIncDec = false;
              }
              lastIndex = nextLastIndex;
              lastSignificantToken = nextLastSignificantToken;
              yield {
                type: "Punctuator",
                value: punctuator
              };
              continue;
            }
            Identifier.lastIndex = lastIndex;
            if (match = Identifier.exec(input)) {
              lastIndex = Identifier.lastIndex;
              nextLastSignificantToken = match[0];
              switch (match[0]) {
                case "for":
                case "if":
                case "while":
                case "with":
                  if (lastSignificantToken !== "." && lastSignificantToken !== "?.") {
                    nextLastSignificantToken = "?NonExpressionParenKeyword";
                  }
              }
              lastSignificantToken = nextLastSignificantToken;
              postfixIncDec = !KeywordsWithExpressionAfter.test(match[0]);
              yield {
                type: match[1] === "#" ? "PrivateIdentifier" : "IdentifierName",
                value: match[0]
              };
              continue;
            }
            StringLiteral.lastIndex = lastIndex;
            if (match = StringLiteral.exec(input)) {
              lastIndex = StringLiteral.lastIndex;
              lastSignificantToken = match[0];
              postfixIncDec = true;
              yield {
                type: "StringLiteral",
                value: match[0],
                closed: match[2] !== void 0
              };
              continue;
            }
            NumericLiteral.lastIndex = lastIndex;
            if (match = NumericLiteral.exec(input)) {
              lastIndex = NumericLiteral.lastIndex;
              lastSignificantToken = match[0];
              postfixIncDec = true;
              yield {
                type: "NumericLiteral",
                value: match[0]
              };
              continue;
            }
            Template.lastIndex = lastIndex;
            if (match = Template.exec(input)) {
              lastIndex = Template.lastIndex;
              lastSignificantToken = match[0];
              if (match[1] === "${") {
                lastSignificantToken = "?InterpolationInTemplate";
                stack.push({
                  tag: "InterpolationInTemplate",
                  nesting: braces.length
                });
                postfixIncDec = false;
                yield {
                  type: "TemplateHead",
                  value: match[0]
                };
              } else {
                postfixIncDec = true;
                yield {
                  type: "NoSubstitutionTemplate",
                  value: match[0],
                  closed: match[1] === "`"
                };
              }
              continue;
            }
            break;
          case "JSXTag":
          case "JSXTagEnd":
            JSXPunctuator.lastIndex = lastIndex;
            if (match = JSXPunctuator.exec(input)) {
              lastIndex = JSXPunctuator.lastIndex;
              nextLastSignificantToken = match[0];
              switch (match[0]) {
                case "<":
                  stack.push({ tag: "JSXTag" });
                  break;
                case ">":
                  stack.pop();
                  if (lastSignificantToken === "/" || mode.tag === "JSXTagEnd") {
                    nextLastSignificantToken = "?JSX";
                    postfixIncDec = true;
                  } else {
                    stack.push({ tag: "JSXChildren" });
                  }
                  break;
                case "{":
                  stack.push({
                    tag: "InterpolationInJSX",
                    nesting: braces.length
                  });
                  nextLastSignificantToken = "?InterpolationInJSX";
                  postfixIncDec = false;
                  break;
                case "/":
                  if (lastSignificantToken === "<") {
                    stack.pop();
                    if (stack[stack.length - 1].tag === "JSXChildren") {
                      stack.pop();
                    }
                    stack.push({ tag: "JSXTagEnd" });
                  }
              }
              lastSignificantToken = nextLastSignificantToken;
              yield {
                type: "JSXPunctuator",
                value: match[0]
              };
              continue;
            }
            JSXIdentifier.lastIndex = lastIndex;
            if (match = JSXIdentifier.exec(input)) {
              lastIndex = JSXIdentifier.lastIndex;
              lastSignificantToken = match[0];
              yield {
                type: "JSXIdentifier",
                value: match[0]
              };
              continue;
            }
            JSXString.lastIndex = lastIndex;
            if (match = JSXString.exec(input)) {
              lastIndex = JSXString.lastIndex;
              lastSignificantToken = match[0];
              yield {
                type: "JSXString",
                value: match[0],
                closed: match[2] !== void 0
              };
              continue;
            }
            break;
          case "JSXChildren":
            JSXText.lastIndex = lastIndex;
            if (match = JSXText.exec(input)) {
              lastIndex = JSXText.lastIndex;
              lastSignificantToken = match[0];
              yield {
                type: "JSXText",
                value: match[0]
              };
              continue;
            }
            switch (input[lastIndex]) {
              case "<":
                stack.push({ tag: "JSXTag" });
                lastIndex++;
                lastSignificantToken = "<";
                yield {
                  type: "JSXPunctuator",
                  value: "<"
                };
                continue;
              case "{":
                stack.push({
                  tag: "InterpolationInJSX",
                  nesting: braces.length
                });
                lastIndex++;
                lastSignificantToken = "?InterpolationInJSX";
                postfixIncDec = false;
                yield {
                  type: "JSXPunctuator",
                  value: "{"
                };
                continue;
            }
        }
        WhiteSpace.lastIndex = lastIndex;
        if (match = WhiteSpace.exec(input)) {
          lastIndex = WhiteSpace.lastIndex;
          yield {
            type: "WhiteSpace",
            value: match[0]
          };
          continue;
        }
        LineTerminatorSequence.lastIndex = lastIndex;
        if (match = LineTerminatorSequence.exec(input)) {
          lastIndex = LineTerminatorSequence.lastIndex;
          postfixIncDec = false;
          if (KeywordsWithNoLineTerminatorAfter.test(lastSignificantToken)) {
            lastSignificantToken = "?NoLineTerminatorHere";
          }
          yield {
            type: "LineTerminatorSequence",
            value: match[0]
          };
          continue;
        }
        MultiLineComment.lastIndex = lastIndex;
        if (match = MultiLineComment.exec(input)) {
          lastIndex = MultiLineComment.lastIndex;
          if (Newline.test(match[0])) {
            postfixIncDec = false;
            if (KeywordsWithNoLineTerminatorAfter.test(lastSignificantToken)) {
              lastSignificantToken = "?NoLineTerminatorHere";
            }
          }
          yield {
            type: "MultiLineComment",
            value: match[0],
            closed: match[1] !== void 0
          };
          continue;
        }
        SingleLineComment.lastIndex = lastIndex;
        if (match = SingleLineComment.exec(input)) {
          lastIndex = SingleLineComment.lastIndex;
          postfixIncDec = false;
          yield {
            type: "SingleLineComment",
            value: match[0]
          };
          continue;
        }
        firstCodePoint = String.fromCodePoint(input.codePointAt(lastIndex));
        lastIndex += firstCodePoint.length;
        lastSignificantToken = firstCodePoint;
        postfixIncDec = false;
        yield {
          type: mode.tag.startsWith("JSX") ? "JSXInvalid" : "Invalid",
          value: firstCodePoint
        };
      }
      return void 0;
    };
  }
});

// node_modules/jquery/dist/jquery.min.js?raw
var require_jquery_min = __commonJS({
  "node_modules/jquery/dist/jquery.min.js?raw"(exports2, module2) {
    !(function(e, t) {
      "use strict";
      "object" == typeof module2 && "object" == typeof module2.exports ? module2.exports = e.document ? t(e, true) : function(e2) {
        if (!e2.document) throw new Error("jQuery requires a window with a document");
        return t(e2);
      } : t(e);
    })("undefined" != typeof window ? window : exports2, function(ie, e) {
      "use strict";
      var oe = [], r = Object.getPrototypeOf, ae = oe.slice, g = oe.flat ? function(e2) {
        return oe.flat.call(e2);
      } : function(e2) {
        return oe.concat.apply([], e2);
      }, s = oe.push, se = oe.indexOf, n = {}, i = n.toString, ue = n.hasOwnProperty, o = ue.toString, a = o.call(Object), le = {}, v = function(e2) {
        return "function" == typeof e2 && "number" != typeof e2.nodeType && "function" != typeof e2.item;
      }, y = function(e2) {
        return null != e2 && e2 === e2.window;
      }, C = ie.document, u = { type: true, src: true, nonce: true, noModule: true };
      function m(e2, t2, n2) {
        var r2, i2, o2 = (n2 = n2 || C).createElement("script");
        if (o2.text = e2, t2) for (r2 in u) (i2 = t2[r2] || t2.getAttribute && t2.getAttribute(r2)) && o2.setAttribute(r2, i2);
        n2.head.appendChild(o2).parentNode.removeChild(o2);
      }
      function x(e2) {
        return null == e2 ? e2 + "" : "object" == typeof e2 || "function" == typeof e2 ? n[i.call(e2)] || "object" : typeof e2;
      }
      var t = "3.7.1", l = /HTML$/i, ce = function(e2, t2) {
        return new ce.fn.init(e2, t2);
      };
      function c(e2) {
        var t2 = !!e2 && "length" in e2 && e2.length, n2 = x(e2);
        return !v(e2) && !y(e2) && ("array" === n2 || 0 === t2 || "number" == typeof t2 && 0 < t2 && t2 - 1 in e2);
      }
      function fe(e2, t2) {
        return e2.nodeName && e2.nodeName.toLowerCase() === t2.toLowerCase();
      }
      ce.fn = ce.prototype = { jquery: t, constructor: ce, length: 0, toArray: function() {
        return ae.call(this);
      }, get: function(e2) {
        return null == e2 ? ae.call(this) : e2 < 0 ? this[e2 + this.length] : this[e2];
      }, pushStack: function(e2) {
        var t2 = ce.merge(this.constructor(), e2);
        return t2.prevObject = this, t2;
      }, each: function(e2) {
        return ce.each(this, e2);
      }, map: function(n2) {
        return this.pushStack(ce.map(this, function(e2, t2) {
          return n2.call(e2, t2, e2);
        }));
      }, slice: function() {
        return this.pushStack(ae.apply(this, arguments));
      }, first: function() {
        return this.eq(0);
      }, last: function() {
        return this.eq(-1);
      }, even: function() {
        return this.pushStack(ce.grep(this, function(e2, t2) {
          return (t2 + 1) % 2;
        }));
      }, odd: function() {
        return this.pushStack(ce.grep(this, function(e2, t2) {
          return t2 % 2;
        }));
      }, eq: function(e2) {
        var t2 = this.length, n2 = +e2 + (e2 < 0 ? t2 : 0);
        return this.pushStack(0 <= n2 && n2 < t2 ? [this[n2]] : []);
      }, end: function() {
        return this.prevObject || this.constructor();
      }, push: s, sort: oe.sort, splice: oe.splice }, ce.extend = ce.fn.extend = function() {
        var e2, t2, n2, r2, i2, o2, a2 = arguments[0] || {}, s2 = 1, u2 = arguments.length, l2 = false;
        for ("boolean" == typeof a2 && (l2 = a2, a2 = arguments[s2] || {}, s2++), "object" == typeof a2 || v(a2) || (a2 = {}), s2 === u2 && (a2 = this, s2--); s2 < u2; s2++) if (null != (e2 = arguments[s2])) for (t2 in e2) r2 = e2[t2], "__proto__" !== t2 && a2 !== r2 && (l2 && r2 && (ce.isPlainObject(r2) || (i2 = Array.isArray(r2))) ? (n2 = a2[t2], o2 = i2 && !Array.isArray(n2) ? [] : i2 || ce.isPlainObject(n2) ? n2 : {}, i2 = false, a2[t2] = ce.extend(l2, o2, r2)) : void 0 !== r2 && (a2[t2] = r2));
        return a2;
      }, ce.extend({ expando: "jQuery" + (t + Math.random()).replace(/\D/g, ""), isReady: true, error: function(e2) {
        throw new Error(e2);
      }, noop: function() {
      }, isPlainObject: function(e2) {
        var t2, n2;
        return !(!e2 || "[object Object]" !== i.call(e2)) && (!(t2 = r(e2)) || "function" == typeof (n2 = ue.call(t2, "constructor") && t2.constructor) && o.call(n2) === a);
      }, isEmptyObject: function(e2) {
        var t2;
        for (t2 in e2) return false;
        return true;
      }, globalEval: function(e2, t2, n2) {
        m(e2, { nonce: t2 && t2.nonce }, n2);
      }, each: function(e2, t2) {
        var n2, r2 = 0;
        if (c(e2)) {
          for (n2 = e2.length; r2 < n2; r2++) if (false === t2.call(e2[r2], r2, e2[r2])) break;
        } else for (r2 in e2) if (false === t2.call(e2[r2], r2, e2[r2])) break;
        return e2;
      }, text: function(e2) {
        var t2, n2 = "", r2 = 0, i2 = e2.nodeType;
        if (!i2) while (t2 = e2[r2++]) n2 += ce.text(t2);
        return 1 === i2 || 11 === i2 ? e2.textContent : 9 === i2 ? e2.documentElement.textContent : 3 === i2 || 4 === i2 ? e2.nodeValue : n2;
      }, makeArray: function(e2, t2) {
        var n2 = t2 || [];
        return null != e2 && (c(Object(e2)) ? ce.merge(n2, "string" == typeof e2 ? [e2] : e2) : s.call(n2, e2)), n2;
      }, inArray: function(e2, t2, n2) {
        return null == t2 ? -1 : se.call(t2, e2, n2);
      }, isXMLDoc: function(e2) {
        var t2 = e2 && e2.namespaceURI, n2 = e2 && (e2.ownerDocument || e2).documentElement;
        return !l.test(t2 || n2 && n2.nodeName || "HTML");
      }, merge: function(e2, t2) {
        for (var n2 = +t2.length, r2 = 0, i2 = e2.length; r2 < n2; r2++) e2[i2++] = t2[r2];
        return e2.length = i2, e2;
      }, grep: function(e2, t2, n2) {
        for (var r2 = [], i2 = 0, o2 = e2.length, a2 = !n2; i2 < o2; i2++) !t2(e2[i2], i2) !== a2 && r2.push(e2[i2]);
        return r2;
      }, map: function(e2, t2, n2) {
        var r2, i2, o2 = 0, a2 = [];
        if (c(e2)) for (r2 = e2.length; o2 < r2; o2++) null != (i2 = t2(e2[o2], o2, n2)) && a2.push(i2);
        else for (o2 in e2) null != (i2 = t2(e2[o2], o2, n2)) && a2.push(i2);
        return g(a2);
      }, guid: 1, support: le }), "function" == typeof Symbol && (ce.fn[Symbol.iterator] = oe[Symbol.iterator]), ce.each("Boolean Number String Function Array Date RegExp Object Error Symbol".split(" "), function(e2, t2) {
        n["[object " + t2 + "]"] = t2.toLowerCase();
      });
      var pe = oe.pop, de = oe.sort, he = oe.splice, ge = "[\\x20\\t\\r\\n\\f]", ve = new RegExp("^" + ge + "+|((?:^|[^\\\\])(?:\\\\.)*)" + ge + "+$", "g");
      ce.contains = function(e2, t2) {
        var n2 = t2 && t2.parentNode;
        return e2 === n2 || !(!n2 || 1 !== n2.nodeType || !(e2.contains ? e2.contains(n2) : e2.compareDocumentPosition && 16 & e2.compareDocumentPosition(n2)));
      };
      var f = /([\0-\x1f\x7f]|^-?\d)|^-$|[^\x80-\uFFFF\w-]/g;
      function p(e2, t2) {
        return t2 ? "\0" === e2 ? "\uFFFD" : e2.slice(0, -1) + "\\" + e2.charCodeAt(e2.length - 1).toString(16) + " " : "\\" + e2;
      }
      ce.escapeSelector = function(e2) {
        return (e2 + "").replace(f, p);
      };
      var ye = C, me = s;
      !(function() {
        var e2, b2, w2, o2, a2, T2, r2, C2, d2, i2, k2 = me, S2 = ce.expando, E2 = 0, n2 = 0, s2 = W2(), c2 = W2(), u2 = W2(), h2 = W2(), l2 = function(e3, t3) {
          return e3 === t3 && (a2 = true), 0;
        }, f2 = "checked|selected|async|autofocus|autoplay|controls|defer|disabled|hidden|ismap|loop|multiple|open|readonly|required|scoped", t2 = "(?:\\\\[\\da-fA-F]{1,6}" + ge + "?|\\\\[^\\r\\n\\f]|[\\w-]|[^\0-\\x7f])+", p2 = "\\[" + ge + "*(" + t2 + ")(?:" + ge + "*([*^$|!~]?=)" + ge + `*(?:'((?:\\\\.|[^\\\\'])*)'|"((?:\\\\.|[^\\\\"])*)"|(` + t2 + "))|)" + ge + "*\\]", g2 = ":(" + t2 + `)(?:\\((('((?:\\\\.|[^\\\\'])*)'|"((?:\\\\.|[^\\\\"])*)")|((?:\\\\.|[^\\\\()[\\]]|` + p2 + ")*)|.*)\\)|)", v2 = new RegExp(ge + "+", "g"), y2 = new RegExp("^" + ge + "*," + ge + "*"), m2 = new RegExp("^" + ge + "*([>+~]|" + ge + ")" + ge + "*"), x2 = new RegExp(ge + "|>"), j2 = new RegExp(g2), A2 = new RegExp("^" + t2 + "$"), D2 = { ID: new RegExp("^#(" + t2 + ")"), CLASS: new RegExp("^\\.(" + t2 + ")"), TAG: new RegExp("^(" + t2 + "|[*])"), ATTR: new RegExp("^" + p2), PSEUDO: new RegExp("^" + g2), CHILD: new RegExp("^:(only|first|last|nth|nth-last)-(child|of-type)(?:\\(" + ge + "*(even|odd|(([+-]|)(\\d*)n|)" + ge + "*(?:([+-]|)" + ge + "*(\\d+)|))" + ge + "*\\)|)", "i"), bool: new RegExp("^(?:" + f2 + ")$", "i"), needsContext: new RegExp("^" + ge + "*[>+~]|:(even|odd|eq|gt|lt|nth|first|last)(?:\\(" + ge + "*((?:-\\d)?\\d*)" + ge + "*\\)|)(?=[^-]|$)", "i") }, N2 = /^(?:input|select|textarea|button)$/i, q2 = /^h\d$/i, L2 = /^(?:#([\w-]+)|(\w+)|\.([\w-]+))$/, H2 = /[+~]/, O2 = new RegExp("\\\\[\\da-fA-F]{1,6}" + ge + "?|\\\\([^\\r\\n\\f])", "g"), P2 = function(e3, t3) {
          var n3 = "0x" + e3.slice(1) - 65536;
          return t3 || (n3 < 0 ? String.fromCharCode(n3 + 65536) : String.fromCharCode(n3 >> 10 | 55296, 1023 & n3 | 56320));
        }, M2 = function() {
          V2();
        }, R2 = J2(function(e3) {
          return true === e3.disabled && fe(e3, "fieldset");
        }, { dir: "parentNode", next: "legend" });
        try {
          k2.apply(oe = ae.call(ye.childNodes), ye.childNodes), oe[ye.childNodes.length].nodeType;
        } catch (e3) {
          k2 = { apply: function(e4, t3) {
            me.apply(e4, ae.call(t3));
          }, call: function(e4) {
            me.apply(e4, ae.call(arguments, 1));
          } };
        }
        function I2(t3, e3, n3, r3) {
          var i3, o3, a3, s3, u3, l3, c3, f3 = e3 && e3.ownerDocument, p3 = e3 ? e3.nodeType : 9;
          if (n3 = n3 || [], "string" != typeof t3 || !t3 || 1 !== p3 && 9 !== p3 && 11 !== p3) return n3;
          if (!r3 && (V2(e3), e3 = e3 || T2, C2)) {
            if (11 !== p3 && (u3 = L2.exec(t3))) if (i3 = u3[1]) {
              if (9 === p3) {
                if (!(a3 = e3.getElementById(i3))) return n3;
                if (a3.id === i3) return k2.call(n3, a3), n3;
              } else if (f3 && (a3 = f3.getElementById(i3)) && I2.contains(e3, a3) && a3.id === i3) return k2.call(n3, a3), n3;
            } else {
              if (u3[2]) return k2.apply(n3, e3.getElementsByTagName(t3)), n3;
              if ((i3 = u3[3]) && e3.getElementsByClassName) return k2.apply(n3, e3.getElementsByClassName(i3)), n3;
            }
            if (!(h2[t3 + " "] || d2 && d2.test(t3))) {
              if (c3 = t3, f3 = e3, 1 === p3 && (x2.test(t3) || m2.test(t3))) {
                (f3 = H2.test(t3) && U2(e3.parentNode) || e3) == e3 && le.scope || ((s3 = e3.getAttribute("id")) ? s3 = ce.escapeSelector(s3) : e3.setAttribute("id", s3 = S2)), o3 = (l3 = Y2(t3)).length;
                while (o3--) l3[o3] = (s3 ? "#" + s3 : ":scope") + " " + Q2(l3[o3]);
                c3 = l3.join(",");
              }
              try {
                return k2.apply(n3, f3.querySelectorAll(c3)), n3;
              } catch (e4) {
                h2(t3, true);
              } finally {
                s3 === S2 && e3.removeAttribute("id");
              }
            }
          }
          return re2(t3.replace(ve, "$1"), e3, n3, r3);
        }
        function W2() {
          var r3 = [];
          return function e3(t3, n3) {
            return r3.push(t3 + " ") > b2.cacheLength && delete e3[r3.shift()], e3[t3 + " "] = n3;
          };
        }
        function F2(e3) {
          return e3[S2] = true, e3;
        }
        function $2(e3) {
          var t3 = T2.createElement("fieldset");
          try {
            return !!e3(t3);
          } catch (e4) {
            return false;
          } finally {
            t3.parentNode && t3.parentNode.removeChild(t3), t3 = null;
          }
        }
        function B2(t3) {
          return function(e3) {
            return fe(e3, "input") && e3.type === t3;
          };
        }
        function _2(t3) {
          return function(e3) {
            return (fe(e3, "input") || fe(e3, "button")) && e3.type === t3;
          };
        }
        function z2(t3) {
          return function(e3) {
            return "form" in e3 ? e3.parentNode && false === e3.disabled ? "label" in e3 ? "label" in e3.parentNode ? e3.parentNode.disabled === t3 : e3.disabled === t3 : e3.isDisabled === t3 || e3.isDisabled !== !t3 && R2(e3) === t3 : e3.disabled === t3 : "label" in e3 && e3.disabled === t3;
          };
        }
        function X2(a3) {
          return F2(function(o3) {
            return o3 = +o3, F2(function(e3, t3) {
              var n3, r3 = a3([], e3.length, o3), i3 = r3.length;
              while (i3--) e3[n3 = r3[i3]] && (e3[n3] = !(t3[n3] = e3[n3]));
            });
          });
        }
        function U2(e3) {
          return e3 && "undefined" != typeof e3.getElementsByTagName && e3;
        }
        function V2(e3) {
          var t3, n3 = e3 ? e3.ownerDocument || e3 : ye;
          return n3 != T2 && 9 === n3.nodeType && n3.documentElement && (r2 = (T2 = n3).documentElement, C2 = !ce.isXMLDoc(T2), i2 = r2.matches || r2.webkitMatchesSelector || r2.msMatchesSelector, r2.msMatchesSelector && ye != T2 && (t3 = T2.defaultView) && t3.top !== t3 && t3.addEventListener("unload", M2), le.getById = $2(function(e4) {
            return r2.appendChild(e4).id = ce.expando, !T2.getElementsByName || !T2.getElementsByName(ce.expando).length;
          }), le.disconnectedMatch = $2(function(e4) {
            return i2.call(e4, "*");
          }), le.scope = $2(function() {
            return T2.querySelectorAll(":scope");
          }), le.cssHas = $2(function() {
            try {
              return T2.querySelector(":has(*,:jqfake)"), false;
            } catch (e4) {
              return true;
            }
          }), le.getById ? (b2.filter.ID = function(e4) {
            var t4 = e4.replace(O2, P2);
            return function(e5) {
              return e5.getAttribute("id") === t4;
            };
          }, b2.find.ID = function(e4, t4) {
            if ("undefined" != typeof t4.getElementById && C2) {
              var n4 = t4.getElementById(e4);
              return n4 ? [n4] : [];
            }
          }) : (b2.filter.ID = function(e4) {
            var n4 = e4.replace(O2, P2);
            return function(e5) {
              var t4 = "undefined" != typeof e5.getAttributeNode && e5.getAttributeNode("id");
              return t4 && t4.value === n4;
            };
          }, b2.find.ID = function(e4, t4) {
            if ("undefined" != typeof t4.getElementById && C2) {
              var n4, r3, i3, o3 = t4.getElementById(e4);
              if (o3) {
                if ((n4 = o3.getAttributeNode("id")) && n4.value === e4) return [o3];
                i3 = t4.getElementsByName(e4), r3 = 0;
                while (o3 = i3[r3++]) if ((n4 = o3.getAttributeNode("id")) && n4.value === e4) return [o3];
              }
              return [];
            }
          }), b2.find.TAG = function(e4, t4) {
            return "undefined" != typeof t4.getElementsByTagName ? t4.getElementsByTagName(e4) : t4.querySelectorAll(e4);
          }, b2.find.CLASS = function(e4, t4) {
            if ("undefined" != typeof t4.getElementsByClassName && C2) return t4.getElementsByClassName(e4);
          }, d2 = [], $2(function(e4) {
            var t4;
            r2.appendChild(e4).innerHTML = "<a id='" + S2 + "' href='' disabled='disabled'></a><select id='" + S2 + "-\r\\' disabled='disabled'><option selected=''></option></select>", e4.querySelectorAll("[selected]").length || d2.push("\\[" + ge + "*(?:value|" + f2 + ")"), e4.querySelectorAll("[id~=" + S2 + "-]").length || d2.push("~="), e4.querySelectorAll("a#" + S2 + "+*").length || d2.push(".#.+[+~]"), e4.querySelectorAll(":checked").length || d2.push(":checked"), (t4 = T2.createElement("input")).setAttribute("type", "hidden"), e4.appendChild(t4).setAttribute("name", "D"), r2.appendChild(e4).disabled = true, 2 !== e4.querySelectorAll(":disabled").length && d2.push(":enabled", ":disabled"), (t4 = T2.createElement("input")).setAttribute("name", ""), e4.appendChild(t4), e4.querySelectorAll("[name='']").length || d2.push("\\[" + ge + "*name" + ge + "*=" + ge + `*(?:''|"")`);
          }), le.cssHas || d2.push(":has"), d2 = d2.length && new RegExp(d2.join("|")), l2 = function(e4, t4) {
            if (e4 === t4) return a2 = true, 0;
            var n4 = !e4.compareDocumentPosition - !t4.compareDocumentPosition;
            return n4 || (1 & (n4 = (e4.ownerDocument || e4) == (t4.ownerDocument || t4) ? e4.compareDocumentPosition(t4) : 1) || !le.sortDetached && t4.compareDocumentPosition(e4) === n4 ? e4 === T2 || e4.ownerDocument == ye && I2.contains(ye, e4) ? -1 : t4 === T2 || t4.ownerDocument == ye && I2.contains(ye, t4) ? 1 : o2 ? se.call(o2, e4) - se.call(o2, t4) : 0 : 4 & n4 ? -1 : 1);
          }), T2;
        }
        for (e2 in I2.matches = function(e3, t3) {
          return I2(e3, null, null, t3);
        }, I2.matchesSelector = function(e3, t3) {
          if (V2(e3), C2 && !h2[t3 + " "] && (!d2 || !d2.test(t3))) try {
            var n3 = i2.call(e3, t3);
            if (n3 || le.disconnectedMatch || e3.document && 11 !== e3.document.nodeType) return n3;
          } catch (e4) {
            h2(t3, true);
          }
          return 0 < I2(t3, T2, null, [e3]).length;
        }, I2.contains = function(e3, t3) {
          return (e3.ownerDocument || e3) != T2 && V2(e3), ce.contains(e3, t3);
        }, I2.attr = function(e3, t3) {
          (e3.ownerDocument || e3) != T2 && V2(e3);
          var n3 = b2.attrHandle[t3.toLowerCase()], r3 = n3 && ue.call(b2.attrHandle, t3.toLowerCase()) ? n3(e3, t3, !C2) : void 0;
          return void 0 !== r3 ? r3 : e3.getAttribute(t3);
        }, I2.error = function(e3) {
          throw new Error("Syntax error, unrecognized expression: " + e3);
        }, ce.uniqueSort = function(e3) {
          var t3, n3 = [], r3 = 0, i3 = 0;
          if (a2 = !le.sortStable, o2 = !le.sortStable && ae.call(e3, 0), de.call(e3, l2), a2) {
            while (t3 = e3[i3++]) t3 === e3[i3] && (r3 = n3.push(i3));
            while (r3--) he.call(e3, n3[r3], 1);
          }
          return o2 = null, e3;
        }, ce.fn.uniqueSort = function() {
          return this.pushStack(ce.uniqueSort(ae.apply(this)));
        }, (b2 = ce.expr = { cacheLength: 50, createPseudo: F2, match: D2, attrHandle: {}, find: {}, relative: { ">": { dir: "parentNode", first: true }, " ": { dir: "parentNode" }, "+": { dir: "previousSibling", first: true }, "~": { dir: "previousSibling" } }, preFilter: { ATTR: function(e3) {
          return e3[1] = e3[1].replace(O2, P2), e3[3] = (e3[3] || e3[4] || e3[5] || "").replace(O2, P2), "~=" === e3[2] && (e3[3] = " " + e3[3] + " "), e3.slice(0, 4);
        }, CHILD: function(e3) {
          return e3[1] = e3[1].toLowerCase(), "nth" === e3[1].slice(0, 3) ? (e3[3] || I2.error(e3[0]), e3[4] = +(e3[4] ? e3[5] + (e3[6] || 1) : 2 * ("even" === e3[3] || "odd" === e3[3])), e3[5] = +(e3[7] + e3[8] || "odd" === e3[3])) : e3[3] && I2.error(e3[0]), e3;
        }, PSEUDO: function(e3) {
          var t3, n3 = !e3[6] && e3[2];
          return D2.CHILD.test(e3[0]) ? null : (e3[3] ? e3[2] = e3[4] || e3[5] || "" : n3 && j2.test(n3) && (t3 = Y2(n3, true)) && (t3 = n3.indexOf(")", n3.length - t3) - n3.length) && (e3[0] = e3[0].slice(0, t3), e3[2] = n3.slice(0, t3)), e3.slice(0, 3));
        } }, filter: { TAG: function(e3) {
          var t3 = e3.replace(O2, P2).toLowerCase();
          return "*" === e3 ? function() {
            return true;
          } : function(e4) {
            return fe(e4, t3);
          };
        }, CLASS: function(e3) {
          var t3 = s2[e3 + " "];
          return t3 || (t3 = new RegExp("(^|" + ge + ")" + e3 + "(" + ge + "|$)")) && s2(e3, function(e4) {
            return t3.test("string" == typeof e4.className && e4.className || "undefined" != typeof e4.getAttribute && e4.getAttribute("class") || "");
          });
        }, ATTR: function(n3, r3, i3) {
          return function(e3) {
            var t3 = I2.attr(e3, n3);
            return null == t3 ? "!=" === r3 : !r3 || (t3 += "", "=" === r3 ? t3 === i3 : "!=" === r3 ? t3 !== i3 : "^=" === r3 ? i3 && 0 === t3.indexOf(i3) : "*=" === r3 ? i3 && -1 < t3.indexOf(i3) : "$=" === r3 ? i3 && t3.slice(-i3.length) === i3 : "~=" === r3 ? -1 < (" " + t3.replace(v2, " ") + " ").indexOf(i3) : "|=" === r3 && (t3 === i3 || t3.slice(0, i3.length + 1) === i3 + "-"));
          };
        }, CHILD: function(d3, e3, t3, h3, g3) {
          var v3 = "nth" !== d3.slice(0, 3), y3 = "last" !== d3.slice(-4), m3 = "of-type" === e3;
          return 1 === h3 && 0 === g3 ? function(e4) {
            return !!e4.parentNode;
          } : function(e4, t4, n3) {
            var r3, i3, o3, a3, s3, u3 = v3 !== y3 ? "nextSibling" : "previousSibling", l3 = e4.parentNode, c3 = m3 && e4.nodeName.toLowerCase(), f3 = !n3 && !m3, p3 = false;
            if (l3) {
              if (v3) {
                while (u3) {
                  o3 = e4;
                  while (o3 = o3[u3]) if (m3 ? fe(o3, c3) : 1 === o3.nodeType) return false;
                  s3 = u3 = "only" === d3 && !s3 && "nextSibling";
                }
                return true;
              }
              if (s3 = [y3 ? l3.firstChild : l3.lastChild], y3 && f3) {
                p3 = (a3 = (r3 = (i3 = l3[S2] || (l3[S2] = {}))[d3] || [])[0] === E2 && r3[1]) && r3[2], o3 = a3 && l3.childNodes[a3];
                while (o3 = ++a3 && o3 && o3[u3] || (p3 = a3 = 0) || s3.pop()) if (1 === o3.nodeType && ++p3 && o3 === e4) {
                  i3[d3] = [E2, a3, p3];
                  break;
                }
              } else if (f3 && (p3 = a3 = (r3 = (i3 = e4[S2] || (e4[S2] = {}))[d3] || [])[0] === E2 && r3[1]), false === p3) {
                while (o3 = ++a3 && o3 && o3[u3] || (p3 = a3 = 0) || s3.pop()) if ((m3 ? fe(o3, c3) : 1 === o3.nodeType) && ++p3 && (f3 && ((i3 = o3[S2] || (o3[S2] = {}))[d3] = [E2, p3]), o3 === e4)) break;
              }
              return (p3 -= g3) === h3 || p3 % h3 == 0 && 0 <= p3 / h3;
            }
          };
        }, PSEUDO: function(e3, o3) {
          var t3, a3 = b2.pseudos[e3] || b2.setFilters[e3.toLowerCase()] || I2.error("unsupported pseudo: " + e3);
          return a3[S2] ? a3(o3) : 1 < a3.length ? (t3 = [e3, e3, "", o3], b2.setFilters.hasOwnProperty(e3.toLowerCase()) ? F2(function(e4, t4) {
            var n3, r3 = a3(e4, o3), i3 = r3.length;
            while (i3--) e4[n3 = se.call(e4, r3[i3])] = !(t4[n3] = r3[i3]);
          }) : function(e4) {
            return a3(e4, 0, t3);
          }) : a3;
        } }, pseudos: { not: F2(function(e3) {
          var r3 = [], i3 = [], s3 = ne2(e3.replace(ve, "$1"));
          return s3[S2] ? F2(function(e4, t3, n3, r4) {
            var i4, o3 = s3(e4, null, r4, []), a3 = e4.length;
            while (a3--) (i4 = o3[a3]) && (e4[a3] = !(t3[a3] = i4));
          }) : function(e4, t3, n3) {
            return r3[0] = e4, s3(r3, null, n3, i3), r3[0] = null, !i3.pop();
          };
        }), has: F2(function(t3) {
          return function(e3) {
            return 0 < I2(t3, e3).length;
          };
        }), contains: F2(function(t3) {
          return t3 = t3.replace(O2, P2), function(e3) {
            return -1 < (e3.textContent || ce.text(e3)).indexOf(t3);
          };
        }), lang: F2(function(n3) {
          return A2.test(n3 || "") || I2.error("unsupported lang: " + n3), n3 = n3.replace(O2, P2).toLowerCase(), function(e3) {
            var t3;
            do {
              if (t3 = C2 ? e3.lang : e3.getAttribute("xml:lang") || e3.getAttribute("lang")) return (t3 = t3.toLowerCase()) === n3 || 0 === t3.indexOf(n3 + "-");
            } while ((e3 = e3.parentNode) && 1 === e3.nodeType);
            return false;
          };
        }), target: function(e3) {
          var t3 = ie.location && ie.location.hash;
          return t3 && t3.slice(1) === e3.id;
        }, root: function(e3) {
          return e3 === r2;
        }, focus: function(e3) {
          return e3 === (function() {
            try {
              return T2.activeElement;
            } catch (e4) {
            }
          })() && T2.hasFocus() && !!(e3.type || e3.href || ~e3.tabIndex);
        }, enabled: z2(false), disabled: z2(true), checked: function(e3) {
          return fe(e3, "input") && !!e3.checked || fe(e3, "option") && !!e3.selected;
        }, selected: function(e3) {
          return e3.parentNode && e3.parentNode.selectedIndex, true === e3.selected;
        }, empty: function(e3) {
          for (e3 = e3.firstChild; e3; e3 = e3.nextSibling) if (e3.nodeType < 6) return false;
          return true;
        }, parent: function(e3) {
          return !b2.pseudos.empty(e3);
        }, header: function(e3) {
          return q2.test(e3.nodeName);
        }, input: function(e3) {
          return N2.test(e3.nodeName);
        }, button: function(e3) {
          return fe(e3, "input") && "button" === e3.type || fe(e3, "button");
        }, text: function(e3) {
          var t3;
          return fe(e3, "input") && "text" === e3.type && (null == (t3 = e3.getAttribute("type")) || "text" === t3.toLowerCase());
        }, first: X2(function() {
          return [0];
        }), last: X2(function(e3, t3) {
          return [t3 - 1];
        }), eq: X2(function(e3, t3, n3) {
          return [n3 < 0 ? n3 + t3 : n3];
        }), even: X2(function(e3, t3) {
          for (var n3 = 0; n3 < t3; n3 += 2) e3.push(n3);
          return e3;
        }), odd: X2(function(e3, t3) {
          for (var n3 = 1; n3 < t3; n3 += 2) e3.push(n3);
          return e3;
        }), lt: X2(function(e3, t3, n3) {
          var r3;
          for (r3 = n3 < 0 ? n3 + t3 : t3 < n3 ? t3 : n3; 0 <= --r3; ) e3.push(r3);
          return e3;
        }), gt: X2(function(e3, t3, n3) {
          for (var r3 = n3 < 0 ? n3 + t3 : n3; ++r3 < t3; ) e3.push(r3);
          return e3;
        }) } }).pseudos.nth = b2.pseudos.eq, { radio: true, checkbox: true, file: true, password: true, image: true }) b2.pseudos[e2] = B2(e2);
        for (e2 in { submit: true, reset: true }) b2.pseudos[e2] = _2(e2);
        function G2() {
        }
        function Y2(e3, t3) {
          var n3, r3, i3, o3, a3, s3, u3, l3 = c2[e3 + " "];
          if (l3) return t3 ? 0 : l3.slice(0);
          a3 = e3, s3 = [], u3 = b2.preFilter;
          while (a3) {
            for (o3 in n3 && !(r3 = y2.exec(a3)) || (r3 && (a3 = a3.slice(r3[0].length) || a3), s3.push(i3 = [])), n3 = false, (r3 = m2.exec(a3)) && (n3 = r3.shift(), i3.push({ value: n3, type: r3[0].replace(ve, " ") }), a3 = a3.slice(n3.length)), b2.filter) !(r3 = D2[o3].exec(a3)) || u3[o3] && !(r3 = u3[o3](r3)) || (n3 = r3.shift(), i3.push({ value: n3, type: o3, matches: r3 }), a3 = a3.slice(n3.length));
            if (!n3) break;
          }
          return t3 ? a3.length : a3 ? I2.error(e3) : c2(e3, s3).slice(0);
        }
        function Q2(e3) {
          for (var t3 = 0, n3 = e3.length, r3 = ""; t3 < n3; t3++) r3 += e3[t3].value;
          return r3;
        }
        function J2(a3, e3, t3) {
          var s3 = e3.dir, u3 = e3.next, l3 = u3 || s3, c3 = t3 && "parentNode" === l3, f3 = n2++;
          return e3.first ? function(e4, t4, n3) {
            while (e4 = e4[s3]) if (1 === e4.nodeType || c3) return a3(e4, t4, n3);
            return false;
          } : function(e4, t4, n3) {
            var r3, i3, o3 = [E2, f3];
            if (n3) {
              while (e4 = e4[s3]) if ((1 === e4.nodeType || c3) && a3(e4, t4, n3)) return true;
            } else while (e4 = e4[s3]) if (1 === e4.nodeType || c3) if (i3 = e4[S2] || (e4[S2] = {}), u3 && fe(e4, u3)) e4 = e4[s3] || e4;
            else {
              if ((r3 = i3[l3]) && r3[0] === E2 && r3[1] === f3) return o3[2] = r3[2];
              if ((i3[l3] = o3)[2] = a3(e4, t4, n3)) return true;
            }
            return false;
          };
        }
        function K2(i3) {
          return 1 < i3.length ? function(e3, t3, n3) {
            var r3 = i3.length;
            while (r3--) if (!i3[r3](e3, t3, n3)) return false;
            return true;
          } : i3[0];
        }
        function Z2(e3, t3, n3, r3, i3) {
          for (var o3, a3 = [], s3 = 0, u3 = e3.length, l3 = null != t3; s3 < u3; s3++) (o3 = e3[s3]) && (n3 && !n3(o3, r3, i3) || (a3.push(o3), l3 && t3.push(s3)));
          return a3;
        }
        function ee2(d3, h3, g3, v3, y3, e3) {
          return v3 && !v3[S2] && (v3 = ee2(v3)), y3 && !y3[S2] && (y3 = ee2(y3, e3)), F2(function(e4, t3, n3, r3) {
            var i3, o3, a3, s3, u3 = [], l3 = [], c3 = t3.length, f3 = e4 || (function(e5, t4, n4) {
              for (var r4 = 0, i4 = t4.length; r4 < i4; r4++) I2(e5, t4[r4], n4);
              return n4;
            })(h3 || "*", n3.nodeType ? [n3] : n3, []), p3 = !d3 || !e4 && h3 ? f3 : Z2(f3, u3, d3, n3, r3);
            if (g3 ? g3(p3, s3 = y3 || (e4 ? d3 : c3 || v3) ? [] : t3, n3, r3) : s3 = p3, v3) {
              i3 = Z2(s3, l3), v3(i3, [], n3, r3), o3 = i3.length;
              while (o3--) (a3 = i3[o3]) && (s3[l3[o3]] = !(p3[l3[o3]] = a3));
            }
            if (e4) {
              if (y3 || d3) {
                if (y3) {
                  i3 = [], o3 = s3.length;
                  while (o3--) (a3 = s3[o3]) && i3.push(p3[o3] = a3);
                  y3(null, s3 = [], i3, r3);
                }
                o3 = s3.length;
                while (o3--) (a3 = s3[o3]) && -1 < (i3 = y3 ? se.call(e4, a3) : u3[o3]) && (e4[i3] = !(t3[i3] = a3));
              }
            } else s3 = Z2(s3 === t3 ? s3.splice(c3, s3.length) : s3), y3 ? y3(null, t3, s3, r3) : k2.apply(t3, s3);
          });
        }
        function te2(e3) {
          for (var i3, t3, n3, r3 = e3.length, o3 = b2.relative[e3[0].type], a3 = o3 || b2.relative[" "], s3 = o3 ? 1 : 0, u3 = J2(function(e4) {
            return e4 === i3;
          }, a3, true), l3 = J2(function(e4) {
            return -1 < se.call(i3, e4);
          }, a3, true), c3 = [function(e4, t4, n4) {
            var r4 = !o3 && (n4 || t4 != w2) || ((i3 = t4).nodeType ? u3(e4, t4, n4) : l3(e4, t4, n4));
            return i3 = null, r4;
          }]; s3 < r3; s3++) if (t3 = b2.relative[e3[s3].type]) c3 = [J2(K2(c3), t3)];
          else {
            if ((t3 = b2.filter[e3[s3].type].apply(null, e3[s3].matches))[S2]) {
              for (n3 = ++s3; n3 < r3; n3++) if (b2.relative[e3[n3].type]) break;
              return ee2(1 < s3 && K2(c3), 1 < s3 && Q2(e3.slice(0, s3 - 1).concat({ value: " " === e3[s3 - 2].type ? "*" : "" })).replace(ve, "$1"), t3, s3 < n3 && te2(e3.slice(s3, n3)), n3 < r3 && te2(e3 = e3.slice(n3)), n3 < r3 && Q2(e3));
            }
            c3.push(t3);
          }
          return K2(c3);
        }
        function ne2(e3, t3) {
          var n3, v3, y3, m3, x3, r3, i3 = [], o3 = [], a3 = u2[e3 + " "];
          if (!a3) {
            t3 || (t3 = Y2(e3)), n3 = t3.length;
            while (n3--) (a3 = te2(t3[n3]))[S2] ? i3.push(a3) : o3.push(a3);
            (a3 = u2(e3, (v3 = o3, m3 = 0 < (y3 = i3).length, x3 = 0 < v3.length, r3 = function(e4, t4, n4, r4, i4) {
              var o4, a4, s3, u3 = 0, l3 = "0", c3 = e4 && [], f3 = [], p3 = w2, d3 = e4 || x3 && b2.find.TAG("*", i4), h3 = E2 += null == p3 ? 1 : Math.random() || 0.1, g3 = d3.length;
              for (i4 && (w2 = t4 == T2 || t4 || i4); l3 !== g3 && null != (o4 = d3[l3]); l3++) {
                if (x3 && o4) {
                  a4 = 0, t4 || o4.ownerDocument == T2 || (V2(o4), n4 = !C2);
                  while (s3 = v3[a4++]) if (s3(o4, t4 || T2, n4)) {
                    k2.call(r4, o4);
                    break;
                  }
                  i4 && (E2 = h3);
                }
                m3 && ((o4 = !s3 && o4) && u3--, e4 && c3.push(o4));
              }
              if (u3 += l3, m3 && l3 !== u3) {
                a4 = 0;
                while (s3 = y3[a4++]) s3(c3, f3, t4, n4);
                if (e4) {
                  if (0 < u3) while (l3--) c3[l3] || f3[l3] || (f3[l3] = pe.call(r4));
                  f3 = Z2(f3);
                }
                k2.apply(r4, f3), i4 && !e4 && 0 < f3.length && 1 < u3 + y3.length && ce.uniqueSort(r4);
              }
              return i4 && (E2 = h3, w2 = p3), c3;
            }, m3 ? F2(r3) : r3))).selector = e3;
          }
          return a3;
        }
        function re2(e3, t3, n3, r3) {
          var i3, o3, a3, s3, u3, l3 = "function" == typeof e3 && e3, c3 = !r3 && Y2(e3 = l3.selector || e3);
          if (n3 = n3 || [], 1 === c3.length) {
            if (2 < (o3 = c3[0] = c3[0].slice(0)).length && "ID" === (a3 = o3[0]).type && 9 === t3.nodeType && C2 && b2.relative[o3[1].type]) {
              if (!(t3 = (b2.find.ID(a3.matches[0].replace(O2, P2), t3) || [])[0])) return n3;
              l3 && (t3 = t3.parentNode), e3 = e3.slice(o3.shift().value.length);
            }
            i3 = D2.needsContext.test(e3) ? 0 : o3.length;
            while (i3--) {
              if (a3 = o3[i3], b2.relative[s3 = a3.type]) break;
              if ((u3 = b2.find[s3]) && (r3 = u3(a3.matches[0].replace(O2, P2), H2.test(o3[0].type) && U2(t3.parentNode) || t3))) {
                if (o3.splice(i3, 1), !(e3 = r3.length && Q2(o3))) return k2.apply(n3, r3), n3;
                break;
              }
            }
          }
          return (l3 || ne2(e3, c3))(r3, t3, !C2, n3, !t3 || H2.test(e3) && U2(t3.parentNode) || t3), n3;
        }
        G2.prototype = b2.filters = b2.pseudos, b2.setFilters = new G2(), le.sortStable = S2.split("").sort(l2).join("") === S2, V2(), le.sortDetached = $2(function(e3) {
          return 1 & e3.compareDocumentPosition(T2.createElement("fieldset"));
        }), ce.find = I2, ce.expr[":"] = ce.expr.pseudos, ce.unique = ce.uniqueSort, I2.compile = ne2, I2.select = re2, I2.setDocument = V2, I2.tokenize = Y2, I2.escape = ce.escapeSelector, I2.getText = ce.text, I2.isXML = ce.isXMLDoc, I2.selectors = ce.expr, I2.support = ce.support, I2.uniqueSort = ce.uniqueSort;
      })();
      var d = function(e2, t2, n2) {
        var r2 = [], i2 = void 0 !== n2;
        while ((e2 = e2[t2]) && 9 !== e2.nodeType) if (1 === e2.nodeType) {
          if (i2 && ce(e2).is(n2)) break;
          r2.push(e2);
        }
        return r2;
      }, h = function(e2, t2) {
        for (var n2 = []; e2; e2 = e2.nextSibling) 1 === e2.nodeType && e2 !== t2 && n2.push(e2);
        return n2;
      }, b = ce.expr.match.needsContext, w = /^<([a-z][^\/\0>:\x20\t\r\n\f]*)[\x20\t\r\n\f]*\/?>(?:<\/\1>|)$/i;
      function T(e2, n2, r2) {
        return v(n2) ? ce.grep(e2, function(e3, t2) {
          return !!n2.call(e3, t2, e3) !== r2;
        }) : n2.nodeType ? ce.grep(e2, function(e3) {
          return e3 === n2 !== r2;
        }) : "string" != typeof n2 ? ce.grep(e2, function(e3) {
          return -1 < se.call(n2, e3) !== r2;
        }) : ce.filter(n2, e2, r2);
      }
      ce.filter = function(e2, t2, n2) {
        var r2 = t2[0];
        return n2 && (e2 = ":not(" + e2 + ")"), 1 === t2.length && 1 === r2.nodeType ? ce.find.matchesSelector(r2, e2) ? [r2] : [] : ce.find.matches(e2, ce.grep(t2, function(e3) {
          return 1 === e3.nodeType;
        }));
      }, ce.fn.extend({ find: function(e2) {
        var t2, n2, r2 = this.length, i2 = this;
        if ("string" != typeof e2) return this.pushStack(ce(e2).filter(function() {
          for (t2 = 0; t2 < r2; t2++) if (ce.contains(i2[t2], this)) return true;
        }));
        for (n2 = this.pushStack([]), t2 = 0; t2 < r2; t2++) ce.find(e2, i2[t2], n2);
        return 1 < r2 ? ce.uniqueSort(n2) : n2;
      }, filter: function(e2) {
        return this.pushStack(T(this, e2 || [], false));
      }, not: function(e2) {
        return this.pushStack(T(this, e2 || [], true));
      }, is: function(e2) {
        return !!T(this, "string" == typeof e2 && b.test(e2) ? ce(e2) : e2 || [], false).length;
      } });
      var k, S = /^(?:\s*(<[\w\W]+>)[^>]*|#([\w-]+))$/;
      (ce.fn.init = function(e2, t2, n2) {
        var r2, i2;
        if (!e2) return this;
        if (n2 = n2 || k, "string" == typeof e2) {
          if (!(r2 = "<" === e2[0] && ">" === e2[e2.length - 1] && 3 <= e2.length ? [null, e2, null] : S.exec(e2)) || !r2[1] && t2) return !t2 || t2.jquery ? (t2 || n2).find(e2) : this.constructor(t2).find(e2);
          if (r2[1]) {
            if (t2 = t2 instanceof ce ? t2[0] : t2, ce.merge(this, ce.parseHTML(r2[1], t2 && t2.nodeType ? t2.ownerDocument || t2 : C, true)), w.test(r2[1]) && ce.isPlainObject(t2)) for (r2 in t2) v(this[r2]) ? this[r2](t2[r2]) : this.attr(r2, t2[r2]);
            return this;
          }
          return (i2 = C.getElementById(r2[2])) && (this[0] = i2, this.length = 1), this;
        }
        return e2.nodeType ? (this[0] = e2, this.length = 1, this) : v(e2) ? void 0 !== n2.ready ? n2.ready(e2) : e2(ce) : ce.makeArray(e2, this);
      }).prototype = ce.fn, k = ce(C);
      var E = /^(?:parents|prev(?:Until|All))/, j = { children: true, contents: true, next: true, prev: true };
      function A(e2, t2) {
        while ((e2 = e2[t2]) && 1 !== e2.nodeType) ;
        return e2;
      }
      ce.fn.extend({ has: function(e2) {
        var t2 = ce(e2, this), n2 = t2.length;
        return this.filter(function() {
          for (var e3 = 0; e3 < n2; e3++) if (ce.contains(this, t2[e3])) return true;
        });
      }, closest: function(e2, t2) {
        var n2, r2 = 0, i2 = this.length, o2 = [], a2 = "string" != typeof e2 && ce(e2);
        if (!b.test(e2)) {
          for (; r2 < i2; r2++) for (n2 = this[r2]; n2 && n2 !== t2; n2 = n2.parentNode) if (n2.nodeType < 11 && (a2 ? -1 < a2.index(n2) : 1 === n2.nodeType && ce.find.matchesSelector(n2, e2))) {
            o2.push(n2);
            break;
          }
        }
        return this.pushStack(1 < o2.length ? ce.uniqueSort(o2) : o2);
      }, index: function(e2) {
        return e2 ? "string" == typeof e2 ? se.call(ce(e2), this[0]) : se.call(this, e2.jquery ? e2[0] : e2) : this[0] && this[0].parentNode ? this.first().prevAll().length : -1;
      }, add: function(e2, t2) {
        return this.pushStack(ce.uniqueSort(ce.merge(this.get(), ce(e2, t2))));
      }, addBack: function(e2) {
        return this.add(null == e2 ? this.prevObject : this.prevObject.filter(e2));
      } }), ce.each({ parent: function(e2) {
        var t2 = e2.parentNode;
        return t2 && 11 !== t2.nodeType ? t2 : null;
      }, parents: function(e2) {
        return d(e2, "parentNode");
      }, parentsUntil: function(e2, t2, n2) {
        return d(e2, "parentNode", n2);
      }, next: function(e2) {
        return A(e2, "nextSibling");
      }, prev: function(e2) {
        return A(e2, "previousSibling");
      }, nextAll: function(e2) {
        return d(e2, "nextSibling");
      }, prevAll: function(e2) {
        return d(e2, "previousSibling");
      }, nextUntil: function(e2, t2, n2) {
        return d(e2, "nextSibling", n2);
      }, prevUntil: function(e2, t2, n2) {
        return d(e2, "previousSibling", n2);
      }, siblings: function(e2) {
        return h((e2.parentNode || {}).firstChild, e2);
      }, children: function(e2) {
        return h(e2.firstChild);
      }, contents: function(e2) {
        return null != e2.contentDocument && r(e2.contentDocument) ? e2.contentDocument : (fe(e2, "template") && (e2 = e2.content || e2), ce.merge([], e2.childNodes));
      } }, function(r2, i2) {
        ce.fn[r2] = function(e2, t2) {
          var n2 = ce.map(this, i2, e2);
          return "Until" !== r2.slice(-5) && (t2 = e2), t2 && "string" == typeof t2 && (n2 = ce.filter(t2, n2)), 1 < this.length && (j[r2] || ce.uniqueSort(n2), E.test(r2) && n2.reverse()), this.pushStack(n2);
        };
      });
      var D = /[^\x20\t\r\n\f]+/g;
      function N(e2) {
        return e2;
      }
      function q(e2) {
        throw e2;
      }
      function L(e2, t2, n2, r2) {
        var i2;
        try {
          e2 && v(i2 = e2.promise) ? i2.call(e2).done(t2).fail(n2) : e2 && v(i2 = e2.then) ? i2.call(e2, t2, n2) : t2.apply(void 0, [e2].slice(r2));
        } catch (e3) {
          n2.apply(void 0, [e3]);
        }
      }
      ce.Callbacks = function(r2) {
        var e2, n2;
        r2 = "string" == typeof r2 ? (e2 = r2, n2 = {}, ce.each(e2.match(D) || [], function(e3, t3) {
          n2[t3] = true;
        }), n2) : ce.extend({}, r2);
        var i2, t2, o2, a2, s2 = [], u2 = [], l2 = -1, c2 = function() {
          for (a2 = a2 || r2.once, o2 = i2 = true; u2.length; l2 = -1) {
            t2 = u2.shift();
            while (++l2 < s2.length) false === s2[l2].apply(t2[0], t2[1]) && r2.stopOnFalse && (l2 = s2.length, t2 = false);
          }
          r2.memory || (t2 = false), i2 = false, a2 && (s2 = t2 ? [] : "");
        }, f2 = { add: function() {
          return s2 && (t2 && !i2 && (l2 = s2.length - 1, u2.push(t2)), (function n3(e3) {
            ce.each(e3, function(e4, t3) {
              v(t3) ? r2.unique && f2.has(t3) || s2.push(t3) : t3 && t3.length && "string" !== x(t3) && n3(t3);
            });
          })(arguments), t2 && !i2 && c2()), this;
        }, remove: function() {
          return ce.each(arguments, function(e3, t3) {
            var n3;
            while (-1 < (n3 = ce.inArray(t3, s2, n3))) s2.splice(n3, 1), n3 <= l2 && l2--;
          }), this;
        }, has: function(e3) {
          return e3 ? -1 < ce.inArray(e3, s2) : 0 < s2.length;
        }, empty: function() {
          return s2 && (s2 = []), this;
        }, disable: function() {
          return a2 = u2 = [], s2 = t2 = "", this;
        }, disabled: function() {
          return !s2;
        }, lock: function() {
          return a2 = u2 = [], t2 || i2 || (s2 = t2 = ""), this;
        }, locked: function() {
          return !!a2;
        }, fireWith: function(e3, t3) {
          return a2 || (t3 = [e3, (t3 = t3 || []).slice ? t3.slice() : t3], u2.push(t3), i2 || c2()), this;
        }, fire: function() {
          return f2.fireWith(this, arguments), this;
        }, fired: function() {
          return !!o2;
        } };
        return f2;
      }, ce.extend({ Deferred: function(e2) {
        var o2 = [["notify", "progress", ce.Callbacks("memory"), ce.Callbacks("memory"), 2], ["resolve", "done", ce.Callbacks("once memory"), ce.Callbacks("once memory"), 0, "resolved"], ["reject", "fail", ce.Callbacks("once memory"), ce.Callbacks("once memory"), 1, "rejected"]], i2 = "pending", a2 = { state: function() {
          return i2;
        }, always: function() {
          return s2.done(arguments).fail(arguments), this;
        }, "catch": function(e3) {
          return a2.then(null, e3);
        }, pipe: function() {
          var i3 = arguments;
          return ce.Deferred(function(r2) {
            ce.each(o2, function(e3, t2) {
              var n2 = v(i3[t2[4]]) && i3[t2[4]];
              s2[t2[1]](function() {
                var e4 = n2 && n2.apply(this, arguments);
                e4 && v(e4.promise) ? e4.promise().progress(r2.notify).done(r2.resolve).fail(r2.reject) : r2[t2[0] + "With"](this, n2 ? [e4] : arguments);
              });
            }), i3 = null;
          }).promise();
        }, then: function(t2, n2, r2) {
          var u2 = 0;
          function l2(i3, o3, a3, s3) {
            return function() {
              var n3 = this, r3 = arguments, e3 = function() {
                var e4, t4;
                if (!(i3 < u2)) {
                  if ((e4 = a3.apply(n3, r3)) === o3.promise()) throw new TypeError("Thenable self-resolution");
                  t4 = e4 && ("object" == typeof e4 || "function" == typeof e4) && e4.then, v(t4) ? s3 ? t4.call(e4, l2(u2, o3, N, s3), l2(u2, o3, q, s3)) : (u2++, t4.call(e4, l2(u2, o3, N, s3), l2(u2, o3, q, s3), l2(u2, o3, N, o3.notifyWith))) : (a3 !== N && (n3 = void 0, r3 = [e4]), (s3 || o3.resolveWith)(n3, r3));
                }
              }, t3 = s3 ? e3 : function() {
                try {
                  e3();
                } catch (e4) {
                  ce.Deferred.exceptionHook && ce.Deferred.exceptionHook(e4, t3.error), u2 <= i3 + 1 && (a3 !== q && (n3 = void 0, r3 = [e4]), o3.rejectWith(n3, r3));
                }
              };
              i3 ? t3() : (ce.Deferred.getErrorHook ? t3.error = ce.Deferred.getErrorHook() : ce.Deferred.getStackHook && (t3.error = ce.Deferred.getStackHook()), ie.setTimeout(t3));
            };
          }
          return ce.Deferred(function(e3) {
            o2[0][3].add(l2(0, e3, v(r2) ? r2 : N, e3.notifyWith)), o2[1][3].add(l2(0, e3, v(t2) ? t2 : N)), o2[2][3].add(l2(0, e3, v(n2) ? n2 : q));
          }).promise();
        }, promise: function(e3) {
          return null != e3 ? ce.extend(e3, a2) : a2;
        } }, s2 = {};
        return ce.each(o2, function(e3, t2) {
          var n2 = t2[2], r2 = t2[5];
          a2[t2[1]] = n2.add, r2 && n2.add(function() {
            i2 = r2;
          }, o2[3 - e3][2].disable, o2[3 - e3][3].disable, o2[0][2].lock, o2[0][3].lock), n2.add(t2[3].fire), s2[t2[0]] = function() {
            return s2[t2[0] + "With"](this === s2 ? void 0 : this, arguments), this;
          }, s2[t2[0] + "With"] = n2.fireWith;
        }), a2.promise(s2), e2 && e2.call(s2, s2), s2;
      }, when: function(e2) {
        var n2 = arguments.length, t2 = n2, r2 = Array(t2), i2 = ae.call(arguments), o2 = ce.Deferred(), a2 = function(t3) {
          return function(e3) {
            r2[t3] = this, i2[t3] = 1 < arguments.length ? ae.call(arguments) : e3, --n2 || o2.resolveWith(r2, i2);
          };
        };
        if (n2 <= 1 && (L(e2, o2.done(a2(t2)).resolve, o2.reject, !n2), "pending" === o2.state() || v(i2[t2] && i2[t2].then))) return o2.then();
        while (t2--) L(i2[t2], a2(t2), o2.reject);
        return o2.promise();
      } });
      var H = /^(Eval|Internal|Range|Reference|Syntax|Type|URI)Error$/;
      ce.Deferred.exceptionHook = function(e2, t2) {
        ie.console && ie.console.warn && e2 && H.test(e2.name) && ie.console.warn("jQuery.Deferred exception: " + e2.message, e2.stack, t2);
      }, ce.readyException = function(e2) {
        ie.setTimeout(function() {
          throw e2;
        });
      };
      var O = ce.Deferred();
      function P() {
        C.removeEventListener("DOMContentLoaded", P), ie.removeEventListener("load", P), ce.ready();
      }
      ce.fn.ready = function(e2) {
        return O.then(e2)["catch"](function(e3) {
          ce.readyException(e3);
        }), this;
      }, ce.extend({ isReady: false, readyWait: 1, ready: function(e2) {
        (true === e2 ? --ce.readyWait : ce.isReady) || (ce.isReady = true) !== e2 && 0 < --ce.readyWait || O.resolveWith(C, [ce]);
      } }), ce.ready.then = O.then, "complete" === C.readyState || "loading" !== C.readyState && !C.documentElement.doScroll ? ie.setTimeout(ce.ready) : (C.addEventListener("DOMContentLoaded", P), ie.addEventListener("load", P));
      var M = function(e2, t2, n2, r2, i2, o2, a2) {
        var s2 = 0, u2 = e2.length, l2 = null == n2;
        if ("object" === x(n2)) for (s2 in i2 = true, n2) M(e2, t2, s2, n2[s2], true, o2, a2);
        else if (void 0 !== r2 && (i2 = true, v(r2) || (a2 = true), l2 && (a2 ? (t2.call(e2, r2), t2 = null) : (l2 = t2, t2 = function(e3, t3, n3) {
          return l2.call(ce(e3), n3);
        })), t2)) for (; s2 < u2; s2++) t2(e2[s2], n2, a2 ? r2 : r2.call(e2[s2], s2, t2(e2[s2], n2)));
        return i2 ? e2 : l2 ? t2.call(e2) : u2 ? t2(e2[0], n2) : o2;
      }, R = /^-ms-/, I = /-([a-z])/g;
      function W(e2, t2) {
        return t2.toUpperCase();
      }
      function F(e2) {
        return e2.replace(R, "ms-").replace(I, W);
      }
      var $ = function(e2) {
        return 1 === e2.nodeType || 9 === e2.nodeType || !+e2.nodeType;
      };
      function B() {
        this.expando = ce.expando + B.uid++;
      }
      B.uid = 1, B.prototype = { cache: function(e2) {
        var t2 = e2[this.expando];
        return t2 || (t2 = {}, $(e2) && (e2.nodeType ? e2[this.expando] = t2 : Object.defineProperty(e2, this.expando, { value: t2, configurable: true }))), t2;
      }, set: function(e2, t2, n2) {
        var r2, i2 = this.cache(e2);
        if ("string" == typeof t2) i2[F(t2)] = n2;
        else for (r2 in t2) i2[F(r2)] = t2[r2];
        return i2;
      }, get: function(e2, t2) {
        return void 0 === t2 ? this.cache(e2) : e2[this.expando] && e2[this.expando][F(t2)];
      }, access: function(e2, t2, n2) {
        return void 0 === t2 || t2 && "string" == typeof t2 && void 0 === n2 ? this.get(e2, t2) : (this.set(e2, t2, n2), void 0 !== n2 ? n2 : t2);
      }, remove: function(e2, t2) {
        var n2, r2 = e2[this.expando];
        if (void 0 !== r2) {
          if (void 0 !== t2) {
            n2 = (t2 = Array.isArray(t2) ? t2.map(F) : (t2 = F(t2)) in r2 ? [t2] : t2.match(D) || []).length;
            while (n2--) delete r2[t2[n2]];
          }
          (void 0 === t2 || ce.isEmptyObject(r2)) && (e2.nodeType ? e2[this.expando] = void 0 : delete e2[this.expando]);
        }
      }, hasData: function(e2) {
        var t2 = e2[this.expando];
        return void 0 !== t2 && !ce.isEmptyObject(t2);
      } };
      var _ = new B(), z = new B(), X = /^(?:\{[\w\W]*\}|\[[\w\W]*\])$/, U = /[A-Z]/g;
      function V(e2, t2, n2) {
        var r2, i2;
        if (void 0 === n2 && 1 === e2.nodeType) if (r2 = "data-" + t2.replace(U, "-$&").toLowerCase(), "string" == typeof (n2 = e2.getAttribute(r2))) {
          try {
            n2 = "true" === (i2 = n2) || "false" !== i2 && ("null" === i2 ? null : i2 === +i2 + "" ? +i2 : X.test(i2) ? JSON.parse(i2) : i2);
          } catch (e3) {
          }
          z.set(e2, t2, n2);
        } else n2 = void 0;
        return n2;
      }
      ce.extend({ hasData: function(e2) {
        return z.hasData(e2) || _.hasData(e2);
      }, data: function(e2, t2, n2) {
        return z.access(e2, t2, n2);
      }, removeData: function(e2, t2) {
        z.remove(e2, t2);
      }, _data: function(e2, t2, n2) {
        return _.access(e2, t2, n2);
      }, _removeData: function(e2, t2) {
        _.remove(e2, t2);
      } }), ce.fn.extend({ data: function(n2, e2) {
        var t2, r2, i2, o2 = this[0], a2 = o2 && o2.attributes;
        if (void 0 === n2) {
          if (this.length && (i2 = z.get(o2), 1 === o2.nodeType && !_.get(o2, "hasDataAttrs"))) {
            t2 = a2.length;
            while (t2--) a2[t2] && 0 === (r2 = a2[t2].name).indexOf("data-") && (r2 = F(r2.slice(5)), V(o2, r2, i2[r2]));
            _.set(o2, "hasDataAttrs", true);
          }
          return i2;
        }
        return "object" == typeof n2 ? this.each(function() {
          z.set(this, n2);
        }) : M(this, function(e3) {
          var t3;
          if (o2 && void 0 === e3) return void 0 !== (t3 = z.get(o2, n2)) ? t3 : void 0 !== (t3 = V(o2, n2)) ? t3 : void 0;
          this.each(function() {
            z.set(this, n2, e3);
          });
        }, null, e2, 1 < arguments.length, null, true);
      }, removeData: function(e2) {
        return this.each(function() {
          z.remove(this, e2);
        });
      } }), ce.extend({ queue: function(e2, t2, n2) {
        var r2;
        if (e2) return t2 = (t2 || "fx") + "queue", r2 = _.get(e2, t2), n2 && (!r2 || Array.isArray(n2) ? r2 = _.access(e2, t2, ce.makeArray(n2)) : r2.push(n2)), r2 || [];
      }, dequeue: function(e2, t2) {
        t2 = t2 || "fx";
        var n2 = ce.queue(e2, t2), r2 = n2.length, i2 = n2.shift(), o2 = ce._queueHooks(e2, t2);
        "inprogress" === i2 && (i2 = n2.shift(), r2--), i2 && ("fx" === t2 && n2.unshift("inprogress"), delete o2.stop, i2.call(e2, function() {
          ce.dequeue(e2, t2);
        }, o2)), !r2 && o2 && o2.empty.fire();
      }, _queueHooks: function(e2, t2) {
        var n2 = t2 + "queueHooks";
        return _.get(e2, n2) || _.access(e2, n2, { empty: ce.Callbacks("once memory").add(function() {
          _.remove(e2, [t2 + "queue", n2]);
        }) });
      } }), ce.fn.extend({ queue: function(t2, n2) {
        var e2 = 2;
        return "string" != typeof t2 && (n2 = t2, t2 = "fx", e2--), arguments.length < e2 ? ce.queue(this[0], t2) : void 0 === n2 ? this : this.each(function() {
          var e3 = ce.queue(this, t2, n2);
          ce._queueHooks(this, t2), "fx" === t2 && "inprogress" !== e3[0] && ce.dequeue(this, t2);
        });
      }, dequeue: function(e2) {
        return this.each(function() {
          ce.dequeue(this, e2);
        });
      }, clearQueue: function(e2) {
        return this.queue(e2 || "fx", []);
      }, promise: function(e2, t2) {
        var n2, r2 = 1, i2 = ce.Deferred(), o2 = this, a2 = this.length, s2 = function() {
          --r2 || i2.resolveWith(o2, [o2]);
        };
        "string" != typeof e2 && (t2 = e2, e2 = void 0), e2 = e2 || "fx";
        while (a2--) (n2 = _.get(o2[a2], e2 + "queueHooks")) && n2.empty && (r2++, n2.empty.add(s2));
        return s2(), i2.promise(t2);
      } });
      var G = /[+-]?(?:\d*\.|)\d+(?:[eE][+-]?\d+|)/.source, Y = new RegExp("^(?:([+-])=|)(" + G + ")([a-z%]*)$", "i"), Q = ["Top", "Right", "Bottom", "Left"], J = C.documentElement, K = function(e2) {
        return ce.contains(e2.ownerDocument, e2);
      }, Z = { composed: true };
      J.getRootNode && (K = function(e2) {
        return ce.contains(e2.ownerDocument, e2) || e2.getRootNode(Z) === e2.ownerDocument;
      });
      var ee = function(e2, t2) {
        return "none" === (e2 = t2 || e2).style.display || "" === e2.style.display && K(e2) && "none" === ce.css(e2, "display");
      };
      function te(e2, t2, n2, r2) {
        var i2, o2, a2 = 20, s2 = r2 ? function() {
          return r2.cur();
        } : function() {
          return ce.css(e2, t2, "");
        }, u2 = s2(), l2 = n2 && n2[3] || (ce.cssNumber[t2] ? "" : "px"), c2 = e2.nodeType && (ce.cssNumber[t2] || "px" !== l2 && +u2) && Y.exec(ce.css(e2, t2));
        if (c2 && c2[3] !== l2) {
          u2 /= 2, l2 = l2 || c2[3], c2 = +u2 || 1;
          while (a2--) ce.style(e2, t2, c2 + l2), (1 - o2) * (1 - (o2 = s2() / u2 || 0.5)) <= 0 && (a2 = 0), c2 /= o2;
          c2 *= 2, ce.style(e2, t2, c2 + l2), n2 = n2 || [];
        }
        return n2 && (c2 = +c2 || +u2 || 0, i2 = n2[1] ? c2 + (n2[1] + 1) * n2[2] : +n2[2], r2 && (r2.unit = l2, r2.start = c2, r2.end = i2)), i2;
      }
      var ne = {};
      function re(e2, t2) {
        for (var n2, r2, i2, o2, a2, s2, u2, l2 = [], c2 = 0, f2 = e2.length; c2 < f2; c2++) (r2 = e2[c2]).style && (n2 = r2.style.display, t2 ? ("none" === n2 && (l2[c2] = _.get(r2, "display") || null, l2[c2] || (r2.style.display = "")), "" === r2.style.display && ee(r2) && (l2[c2] = (u2 = a2 = o2 = void 0, a2 = (i2 = r2).ownerDocument, s2 = i2.nodeName, (u2 = ne[s2]) || (o2 = a2.body.appendChild(a2.createElement(s2)), u2 = ce.css(o2, "display"), o2.parentNode.removeChild(o2), "none" === u2 && (u2 = "block"), ne[s2] = u2)))) : "none" !== n2 && (l2[c2] = "none", _.set(r2, "display", n2)));
        for (c2 = 0; c2 < f2; c2++) null != l2[c2] && (e2[c2].style.display = l2[c2]);
        return e2;
      }
      ce.fn.extend({ show: function() {
        return re(this, true);
      }, hide: function() {
        return re(this);
      }, toggle: function(e2) {
        return "boolean" == typeof e2 ? e2 ? this.show() : this.hide() : this.each(function() {
          ee(this) ? ce(this).show() : ce(this).hide();
        });
      } });
      var xe, be, we = /^(?:checkbox|radio)$/i, Te = /<([a-z][^\/\0>\x20\t\r\n\f]*)/i, Ce = /^$|^module$|\/(?:java|ecma)script/i;
      xe = C.createDocumentFragment().appendChild(C.createElement("div")), (be = C.createElement("input")).setAttribute("type", "radio"), be.setAttribute("checked", "checked"), be.setAttribute("name", "t"), xe.appendChild(be), le.checkClone = xe.cloneNode(true).cloneNode(true).lastChild.checked, xe.innerHTML = "<textarea>x</textarea>", le.noCloneChecked = !!xe.cloneNode(true).lastChild.defaultValue, xe.innerHTML = "<option></option>", le.option = !!xe.lastChild;
      var ke = { thead: [1, "<table>", "</table>"], col: [2, "<table><colgroup>", "</colgroup></table>"], tr: [2, "<table><tbody>", "</tbody></table>"], td: [3, "<table><tbody><tr>", "</tr></tbody></table>"], _default: [0, "", ""] };
      function Se(e2, t2) {
        var n2;
        return n2 = "undefined" != typeof e2.getElementsByTagName ? e2.getElementsByTagName(t2 || "*") : "undefined" != typeof e2.querySelectorAll ? e2.querySelectorAll(t2 || "*") : [], void 0 === t2 || t2 && fe(e2, t2) ? ce.merge([e2], n2) : n2;
      }
      function Ee(e2, t2) {
        for (var n2 = 0, r2 = e2.length; n2 < r2; n2++) _.set(e2[n2], "globalEval", !t2 || _.get(t2[n2], "globalEval"));
      }
      ke.tbody = ke.tfoot = ke.colgroup = ke.caption = ke.thead, ke.th = ke.td, le.option || (ke.optgroup = ke.option = [1, "<select multiple='multiple'>", "</select>"]);
      var je = /<|&#?\w+;/;
      function Ae(e2, t2, n2, r2, i2) {
        for (var o2, a2, s2, u2, l2, c2, f2 = t2.createDocumentFragment(), p2 = [], d2 = 0, h2 = e2.length; d2 < h2; d2++) if ((o2 = e2[d2]) || 0 === o2) if ("object" === x(o2)) ce.merge(p2, o2.nodeType ? [o2] : o2);
        else if (je.test(o2)) {
          a2 = a2 || f2.appendChild(t2.createElement("div")), s2 = (Te.exec(o2) || ["", ""])[1].toLowerCase(), u2 = ke[s2] || ke._default, a2.innerHTML = u2[1] + ce.htmlPrefilter(o2) + u2[2], c2 = u2[0];
          while (c2--) a2 = a2.lastChild;
          ce.merge(p2, a2.childNodes), (a2 = f2.firstChild).textContent = "";
        } else p2.push(t2.createTextNode(o2));
        f2.textContent = "", d2 = 0;
        while (o2 = p2[d2++]) if (r2 && -1 < ce.inArray(o2, r2)) i2 && i2.push(o2);
        else if (l2 = K(o2), a2 = Se(f2.appendChild(o2), "script"), l2 && Ee(a2), n2) {
          c2 = 0;
          while (o2 = a2[c2++]) Ce.test(o2.type || "") && n2.push(o2);
        }
        return f2;
      }
      var De = /^([^.]*)(?:\.(.+)|)/;
      function Ne() {
        return true;
      }
      function qe() {
        return false;
      }
      function Le(e2, t2, n2, r2, i2, o2) {
        var a2, s2;
        if ("object" == typeof t2) {
          for (s2 in "string" != typeof n2 && (r2 = r2 || n2, n2 = void 0), t2) Le(e2, s2, n2, r2, t2[s2], o2);
          return e2;
        }
        if (null == r2 && null == i2 ? (i2 = n2, r2 = n2 = void 0) : null == i2 && ("string" == typeof n2 ? (i2 = r2, r2 = void 0) : (i2 = r2, r2 = n2, n2 = void 0)), false === i2) i2 = qe;
        else if (!i2) return e2;
        return 1 === o2 && (a2 = i2, (i2 = function(e3) {
          return ce().off(e3), a2.apply(this, arguments);
        }).guid = a2.guid || (a2.guid = ce.guid++)), e2.each(function() {
          ce.event.add(this, t2, i2, r2, n2);
        });
      }
      function He(e2, r2, t2) {
        t2 ? (_.set(e2, r2, false), ce.event.add(e2, r2, { namespace: false, handler: function(e3) {
          var t3, n2 = _.get(this, r2);
          if (1 & e3.isTrigger && this[r2]) {
            if (n2) (ce.event.special[r2] || {}).delegateType && e3.stopPropagation();
            else if (n2 = ae.call(arguments), _.set(this, r2, n2), this[r2](), t3 = _.get(this, r2), _.set(this, r2, false), n2 !== t3) return e3.stopImmediatePropagation(), e3.preventDefault(), t3;
          } else n2 && (_.set(this, r2, ce.event.trigger(n2[0], n2.slice(1), this)), e3.stopPropagation(), e3.isImmediatePropagationStopped = Ne);
        } })) : void 0 === _.get(e2, r2) && ce.event.add(e2, r2, Ne);
      }
      ce.event = { global: {}, add: function(t2, e2, n2, r2, i2) {
        var o2, a2, s2, u2, l2, c2, f2, p2, d2, h2, g2, v2 = _.get(t2);
        if ($(t2)) {
          n2.handler && (n2 = (o2 = n2).handler, i2 = o2.selector), i2 && ce.find.matchesSelector(J, i2), n2.guid || (n2.guid = ce.guid++), (u2 = v2.events) || (u2 = v2.events = /* @__PURE__ */ Object.create(null)), (a2 = v2.handle) || (a2 = v2.handle = function(e3) {
            return "undefined" != typeof ce && ce.event.triggered !== e3.type ? ce.event.dispatch.apply(t2, arguments) : void 0;
          }), l2 = (e2 = (e2 || "").match(D) || [""]).length;
          while (l2--) d2 = g2 = (s2 = De.exec(e2[l2]) || [])[1], h2 = (s2[2] || "").split(".").sort(), d2 && (f2 = ce.event.special[d2] || {}, d2 = (i2 ? f2.delegateType : f2.bindType) || d2, f2 = ce.event.special[d2] || {}, c2 = ce.extend({ type: d2, origType: g2, data: r2, handler: n2, guid: n2.guid, selector: i2, needsContext: i2 && ce.expr.match.needsContext.test(i2), namespace: h2.join(".") }, o2), (p2 = u2[d2]) || ((p2 = u2[d2] = []).delegateCount = 0, f2.setup && false !== f2.setup.call(t2, r2, h2, a2) || t2.addEventListener && t2.addEventListener(d2, a2)), f2.add && (f2.add.call(t2, c2), c2.handler.guid || (c2.handler.guid = n2.guid)), i2 ? p2.splice(p2.delegateCount++, 0, c2) : p2.push(c2), ce.event.global[d2] = true);
        }
      }, remove: function(e2, t2, n2, r2, i2) {
        var o2, a2, s2, u2, l2, c2, f2, p2, d2, h2, g2, v2 = _.hasData(e2) && _.get(e2);
        if (v2 && (u2 = v2.events)) {
          l2 = (t2 = (t2 || "").match(D) || [""]).length;
          while (l2--) if (d2 = g2 = (s2 = De.exec(t2[l2]) || [])[1], h2 = (s2[2] || "").split(".").sort(), d2) {
            f2 = ce.event.special[d2] || {}, p2 = u2[d2 = (r2 ? f2.delegateType : f2.bindType) || d2] || [], s2 = s2[2] && new RegExp("(^|\\.)" + h2.join("\\.(?:.*\\.|)") + "(\\.|$)"), a2 = o2 = p2.length;
            while (o2--) c2 = p2[o2], !i2 && g2 !== c2.origType || n2 && n2.guid !== c2.guid || s2 && !s2.test(c2.namespace) || r2 && r2 !== c2.selector && ("**" !== r2 || !c2.selector) || (p2.splice(o2, 1), c2.selector && p2.delegateCount--, f2.remove && f2.remove.call(e2, c2));
            a2 && !p2.length && (f2.teardown && false !== f2.teardown.call(e2, h2, v2.handle) || ce.removeEvent(e2, d2, v2.handle), delete u2[d2]);
          } else for (d2 in u2) ce.event.remove(e2, d2 + t2[l2], n2, r2, true);
          ce.isEmptyObject(u2) && _.remove(e2, "handle events");
        }
      }, dispatch: function(e2) {
        var t2, n2, r2, i2, o2, a2, s2 = new Array(arguments.length), u2 = ce.event.fix(e2), l2 = (_.get(this, "events") || /* @__PURE__ */ Object.create(null))[u2.type] || [], c2 = ce.event.special[u2.type] || {};
        for (s2[0] = u2, t2 = 1; t2 < arguments.length; t2++) s2[t2] = arguments[t2];
        if (u2.delegateTarget = this, !c2.preDispatch || false !== c2.preDispatch.call(this, u2)) {
          a2 = ce.event.handlers.call(this, u2, l2), t2 = 0;
          while ((i2 = a2[t2++]) && !u2.isPropagationStopped()) {
            u2.currentTarget = i2.elem, n2 = 0;
            while ((o2 = i2.handlers[n2++]) && !u2.isImmediatePropagationStopped()) u2.rnamespace && false !== o2.namespace && !u2.rnamespace.test(o2.namespace) || (u2.handleObj = o2, u2.data = o2.data, void 0 !== (r2 = ((ce.event.special[o2.origType] || {}).handle || o2.handler).apply(i2.elem, s2)) && false === (u2.result = r2) && (u2.preventDefault(), u2.stopPropagation()));
          }
          return c2.postDispatch && c2.postDispatch.call(this, u2), u2.result;
        }
      }, handlers: function(e2, t2) {
        var n2, r2, i2, o2, a2, s2 = [], u2 = t2.delegateCount, l2 = e2.target;
        if (u2 && l2.nodeType && !("click" === e2.type && 1 <= e2.button)) {
          for (; l2 !== this; l2 = l2.parentNode || this) if (1 === l2.nodeType && ("click" !== e2.type || true !== l2.disabled)) {
            for (o2 = [], a2 = {}, n2 = 0; n2 < u2; n2++) void 0 === a2[i2 = (r2 = t2[n2]).selector + " "] && (a2[i2] = r2.needsContext ? -1 < ce(i2, this).index(l2) : ce.find(i2, this, null, [l2]).length), a2[i2] && o2.push(r2);
            o2.length && s2.push({ elem: l2, handlers: o2 });
          }
        }
        return l2 = this, u2 < t2.length && s2.push({ elem: l2, handlers: t2.slice(u2) }), s2;
      }, addProp: function(t2, e2) {
        Object.defineProperty(ce.Event.prototype, t2, { enumerable: true, configurable: true, get: v(e2) ? function() {
          if (this.originalEvent) return e2(this.originalEvent);
        } : function() {
          if (this.originalEvent) return this.originalEvent[t2];
        }, set: function(e3) {
          Object.defineProperty(this, t2, { enumerable: true, configurable: true, writable: true, value: e3 });
        } });
      }, fix: function(e2) {
        return e2[ce.expando] ? e2 : new ce.Event(e2);
      }, special: { load: { noBubble: true }, click: { setup: function(e2) {
        var t2 = this || e2;
        return we.test(t2.type) && t2.click && fe(t2, "input") && He(t2, "click", true), false;
      }, trigger: function(e2) {
        var t2 = this || e2;
        return we.test(t2.type) && t2.click && fe(t2, "input") && He(t2, "click"), true;
      }, _default: function(e2) {
        var t2 = e2.target;
        return we.test(t2.type) && t2.click && fe(t2, "input") && _.get(t2, "click") || fe(t2, "a");
      } }, beforeunload: { postDispatch: function(e2) {
        void 0 !== e2.result && e2.originalEvent && (e2.originalEvent.returnValue = e2.result);
      } } } }, ce.removeEvent = function(e2, t2, n2) {
        e2.removeEventListener && e2.removeEventListener(t2, n2);
      }, ce.Event = function(e2, t2) {
        if (!(this instanceof ce.Event)) return new ce.Event(e2, t2);
        e2 && e2.type ? (this.originalEvent = e2, this.type = e2.type, this.isDefaultPrevented = e2.defaultPrevented || void 0 === e2.defaultPrevented && false === e2.returnValue ? Ne : qe, this.target = e2.target && 3 === e2.target.nodeType ? e2.target.parentNode : e2.target, this.currentTarget = e2.currentTarget, this.relatedTarget = e2.relatedTarget) : this.type = e2, t2 && ce.extend(this, t2), this.timeStamp = e2 && e2.timeStamp || Date.now(), this[ce.expando] = true;
      }, ce.Event.prototype = { constructor: ce.Event, isDefaultPrevented: qe, isPropagationStopped: qe, isImmediatePropagationStopped: qe, isSimulated: false, preventDefault: function() {
        var e2 = this.originalEvent;
        this.isDefaultPrevented = Ne, e2 && !this.isSimulated && e2.preventDefault();
      }, stopPropagation: function() {
        var e2 = this.originalEvent;
        this.isPropagationStopped = Ne, e2 && !this.isSimulated && e2.stopPropagation();
      }, stopImmediatePropagation: function() {
        var e2 = this.originalEvent;
        this.isImmediatePropagationStopped = Ne, e2 && !this.isSimulated && e2.stopImmediatePropagation(), this.stopPropagation();
      } }, ce.each({ altKey: true, bubbles: true, cancelable: true, changedTouches: true, ctrlKey: true, detail: true, eventPhase: true, metaKey: true, pageX: true, pageY: true, shiftKey: true, view: true, "char": true, code: true, charCode: true, key: true, keyCode: true, button: true, buttons: true, clientX: true, clientY: true, offsetX: true, offsetY: true, pointerId: true, pointerType: true, screenX: true, screenY: true, targetTouches: true, toElement: true, touches: true, which: true }, ce.event.addProp), ce.each({ focus: "focusin", blur: "focusout" }, function(r2, i2) {
        function o2(e2) {
          if (C.documentMode) {
            var t2 = _.get(this, "handle"), n2 = ce.event.fix(e2);
            n2.type = "focusin" === e2.type ? "focus" : "blur", n2.isSimulated = true, t2(e2), n2.target === n2.currentTarget && t2(n2);
          } else ce.event.simulate(i2, e2.target, ce.event.fix(e2));
        }
        ce.event.special[r2] = { setup: function() {
          var e2;
          if (He(this, r2, true), !C.documentMode) return false;
          (e2 = _.get(this, i2)) || this.addEventListener(i2, o2), _.set(this, i2, (e2 || 0) + 1);
        }, trigger: function() {
          return He(this, r2), true;
        }, teardown: function() {
          var e2;
          if (!C.documentMode) return false;
          (e2 = _.get(this, i2) - 1) ? _.set(this, i2, e2) : (this.removeEventListener(i2, o2), _.remove(this, i2));
        }, _default: function(e2) {
          return _.get(e2.target, r2);
        }, delegateType: i2 }, ce.event.special[i2] = { setup: function() {
          var e2 = this.ownerDocument || this.document || this, t2 = C.documentMode ? this : e2, n2 = _.get(t2, i2);
          n2 || (C.documentMode ? this.addEventListener(i2, o2) : e2.addEventListener(r2, o2, true)), _.set(t2, i2, (n2 || 0) + 1);
        }, teardown: function() {
          var e2 = this.ownerDocument || this.document || this, t2 = C.documentMode ? this : e2, n2 = _.get(t2, i2) - 1;
          n2 ? _.set(t2, i2, n2) : (C.documentMode ? this.removeEventListener(i2, o2) : e2.removeEventListener(r2, o2, true), _.remove(t2, i2));
        } };
      }), ce.each({ mouseenter: "mouseover", mouseleave: "mouseout", pointerenter: "pointerover", pointerleave: "pointerout" }, function(e2, i2) {
        ce.event.special[e2] = { delegateType: i2, bindType: i2, handle: function(e3) {
          var t2, n2 = e3.relatedTarget, r2 = e3.handleObj;
          return n2 && (n2 === this || ce.contains(this, n2)) || (e3.type = r2.origType, t2 = r2.handler.apply(this, arguments), e3.type = i2), t2;
        } };
      }), ce.fn.extend({ on: function(e2, t2, n2, r2) {
        return Le(this, e2, t2, n2, r2);
      }, one: function(e2, t2, n2, r2) {
        return Le(this, e2, t2, n2, r2, 1);
      }, off: function(e2, t2, n2) {
        var r2, i2;
        if (e2 && e2.preventDefault && e2.handleObj) return r2 = e2.handleObj, ce(e2.delegateTarget).off(r2.namespace ? r2.origType + "." + r2.namespace : r2.origType, r2.selector, r2.handler), this;
        if ("object" == typeof e2) {
          for (i2 in e2) this.off(i2, t2, e2[i2]);
          return this;
        }
        return false !== t2 && "function" != typeof t2 || (n2 = t2, t2 = void 0), false === n2 && (n2 = qe), this.each(function() {
          ce.event.remove(this, e2, n2, t2);
        });
      } });
      var Oe = /<script|<style|<link/i, Pe = /checked\s*(?:[^=]|=\s*.checked.)/i, Me = /^\s*<!\[CDATA\[|\]\]>\s*$/g;
      function Re(e2, t2) {
        return fe(e2, "table") && fe(11 !== t2.nodeType ? t2 : t2.firstChild, "tr") && ce(e2).children("tbody")[0] || e2;
      }
      function Ie(e2) {
        return e2.type = (null !== e2.getAttribute("type")) + "/" + e2.type, e2;
      }
      function We(e2) {
        return "true/" === (e2.type || "").slice(0, 5) ? e2.type = e2.type.slice(5) : e2.removeAttribute("type"), e2;
      }
      function Fe(e2, t2) {
        var n2, r2, i2, o2, a2, s2;
        if (1 === t2.nodeType) {
          if (_.hasData(e2) && (s2 = _.get(e2).events)) for (i2 in _.remove(t2, "handle events"), s2) for (n2 = 0, r2 = s2[i2].length; n2 < r2; n2++) ce.event.add(t2, i2, s2[i2][n2]);
          z.hasData(e2) && (o2 = z.access(e2), a2 = ce.extend({}, o2), z.set(t2, a2));
        }
      }
      function $e(n2, r2, i2, o2) {
        r2 = g(r2);
        var e2, t2, a2, s2, u2, l2, c2 = 0, f2 = n2.length, p2 = f2 - 1, d2 = r2[0], h2 = v(d2);
        if (h2 || 1 < f2 && "string" == typeof d2 && !le.checkClone && Pe.test(d2)) return n2.each(function(e3) {
          var t3 = n2.eq(e3);
          h2 && (r2[0] = d2.call(this, e3, t3.html())), $e(t3, r2, i2, o2);
        });
        if (f2 && (t2 = (e2 = Ae(r2, n2[0].ownerDocument, false, n2, o2)).firstChild, 1 === e2.childNodes.length && (e2 = t2), t2 || o2)) {
          for (s2 = (a2 = ce.map(Se(e2, "script"), Ie)).length; c2 < f2; c2++) u2 = e2, c2 !== p2 && (u2 = ce.clone(u2, true, true), s2 && ce.merge(a2, Se(u2, "script"))), i2.call(n2[c2], u2, c2);
          if (s2) for (l2 = a2[a2.length - 1].ownerDocument, ce.map(a2, We), c2 = 0; c2 < s2; c2++) u2 = a2[c2], Ce.test(u2.type || "") && !_.access(u2, "globalEval") && ce.contains(l2, u2) && (u2.src && "module" !== (u2.type || "").toLowerCase() ? ce._evalUrl && !u2.noModule && ce._evalUrl(u2.src, { nonce: u2.nonce || u2.getAttribute("nonce") }, l2) : m(u2.textContent.replace(Me, ""), u2, l2));
        }
        return n2;
      }
      function Be(e2, t2, n2) {
        for (var r2, i2 = t2 ? ce.filter(t2, e2) : e2, o2 = 0; null != (r2 = i2[o2]); o2++) n2 || 1 !== r2.nodeType || ce.cleanData(Se(r2)), r2.parentNode && (n2 && K(r2) && Ee(Se(r2, "script")), r2.parentNode.removeChild(r2));
        return e2;
      }
      ce.extend({ htmlPrefilter: function(e2) {
        return e2;
      }, clone: function(e2, t2, n2) {
        var r2, i2, o2, a2, s2, u2, l2, c2 = e2.cloneNode(true), f2 = K(e2);
        if (!(le.noCloneChecked || 1 !== e2.nodeType && 11 !== e2.nodeType || ce.isXMLDoc(e2))) for (a2 = Se(c2), r2 = 0, i2 = (o2 = Se(e2)).length; r2 < i2; r2++) s2 = o2[r2], u2 = a2[r2], void 0, "input" === (l2 = u2.nodeName.toLowerCase()) && we.test(s2.type) ? u2.checked = s2.checked : "input" !== l2 && "textarea" !== l2 || (u2.defaultValue = s2.defaultValue);
        if (t2) if (n2) for (o2 = o2 || Se(e2), a2 = a2 || Se(c2), r2 = 0, i2 = o2.length; r2 < i2; r2++) Fe(o2[r2], a2[r2]);
        else Fe(e2, c2);
        return 0 < (a2 = Se(c2, "script")).length && Ee(a2, !f2 && Se(e2, "script")), c2;
      }, cleanData: function(e2) {
        for (var t2, n2, r2, i2 = ce.event.special, o2 = 0; void 0 !== (n2 = e2[o2]); o2++) if ($(n2)) {
          if (t2 = n2[_.expando]) {
            if (t2.events) for (r2 in t2.events) i2[r2] ? ce.event.remove(n2, r2) : ce.removeEvent(n2, r2, t2.handle);
            n2[_.expando] = void 0;
          }
          n2[z.expando] && (n2[z.expando] = void 0);
        }
      } }), ce.fn.extend({ detach: function(e2) {
        return Be(this, e2, true);
      }, remove: function(e2) {
        return Be(this, e2);
      }, text: function(e2) {
        return M(this, function(e3) {
          return void 0 === e3 ? ce.text(this) : this.empty().each(function() {
            1 !== this.nodeType && 11 !== this.nodeType && 9 !== this.nodeType || (this.textContent = e3);
          });
        }, null, e2, arguments.length);
      }, append: function() {
        return $e(this, arguments, function(e2) {
          1 !== this.nodeType && 11 !== this.nodeType && 9 !== this.nodeType || Re(this, e2).appendChild(e2);
        });
      }, prepend: function() {
        return $e(this, arguments, function(e2) {
          if (1 === this.nodeType || 11 === this.nodeType || 9 === this.nodeType) {
            var t2 = Re(this, e2);
            t2.insertBefore(e2, t2.firstChild);
          }
        });
      }, before: function() {
        return $e(this, arguments, function(e2) {
          this.parentNode && this.parentNode.insertBefore(e2, this);
        });
      }, after: function() {
        return $e(this, arguments, function(e2) {
          this.parentNode && this.parentNode.insertBefore(e2, this.nextSibling);
        });
      }, empty: function() {
        for (var e2, t2 = 0; null != (e2 = this[t2]); t2++) 1 === e2.nodeType && (ce.cleanData(Se(e2, false)), e2.textContent = "");
        return this;
      }, clone: function(e2, t2) {
        return e2 = null != e2 && e2, t2 = null == t2 ? e2 : t2, this.map(function() {
          return ce.clone(this, e2, t2);
        });
      }, html: function(e2) {
        return M(this, function(e3) {
          var t2 = this[0] || {}, n2 = 0, r2 = this.length;
          if (void 0 === e3 && 1 === t2.nodeType) return t2.innerHTML;
          if ("string" == typeof e3 && !Oe.test(e3) && !ke[(Te.exec(e3) || ["", ""])[1].toLowerCase()]) {
            e3 = ce.htmlPrefilter(e3);
            try {
              for (; n2 < r2; n2++) 1 === (t2 = this[n2] || {}).nodeType && (ce.cleanData(Se(t2, false)), t2.innerHTML = e3);
              t2 = 0;
            } catch (e4) {
            }
          }
          t2 && this.empty().append(e3);
        }, null, e2, arguments.length);
      }, replaceWith: function() {
        var n2 = [];
        return $e(this, arguments, function(e2) {
          var t2 = this.parentNode;
          ce.inArray(this, n2) < 0 && (ce.cleanData(Se(this)), t2 && t2.replaceChild(e2, this));
        }, n2);
      } }), ce.each({ appendTo: "append", prependTo: "prepend", insertBefore: "before", insertAfter: "after", replaceAll: "replaceWith" }, function(e2, a2) {
        ce.fn[e2] = function(e3) {
          for (var t2, n2 = [], r2 = ce(e3), i2 = r2.length - 1, o2 = 0; o2 <= i2; o2++) t2 = o2 === i2 ? this : this.clone(true), ce(r2[o2])[a2](t2), s.apply(n2, t2.get());
          return this.pushStack(n2);
        };
      });
      var _e = new RegExp("^(" + G + ")(?!px)[a-z%]+$", "i"), ze = /^--/, Xe = function(e2) {
        var t2 = e2.ownerDocument.defaultView;
        return t2 && t2.opener || (t2 = ie), t2.getComputedStyle(e2);
      }, Ue = function(e2, t2, n2) {
        var r2, i2, o2 = {};
        for (i2 in t2) o2[i2] = e2.style[i2], e2.style[i2] = t2[i2];
        for (i2 in r2 = n2.call(e2), t2) e2.style[i2] = o2[i2];
        return r2;
      }, Ve = new RegExp(Q.join("|"), "i");
      function Ge(e2, t2, n2) {
        var r2, i2, o2, a2, s2 = ze.test(t2), u2 = e2.style;
        return (n2 = n2 || Xe(e2)) && (a2 = n2.getPropertyValue(t2) || n2[t2], s2 && a2 && (a2 = a2.replace(ve, "$1") || void 0), "" !== a2 || K(e2) || (a2 = ce.style(e2, t2)), !le.pixelBoxStyles() && _e.test(a2) && Ve.test(t2) && (r2 = u2.width, i2 = u2.minWidth, o2 = u2.maxWidth, u2.minWidth = u2.maxWidth = u2.width = a2, a2 = n2.width, u2.width = r2, u2.minWidth = i2, u2.maxWidth = o2)), void 0 !== a2 ? a2 + "" : a2;
      }
      function Ye(e2, t2) {
        return { get: function() {
          if (!e2()) return (this.get = t2).apply(this, arguments);
          delete this.get;
        } };
      }
      !(function() {
        function e2() {
          if (l2) {
            u2.style.cssText = "position:absolute;left:-11111px;width:60px;margin-top:1px;padding:0;border:0", l2.style.cssText = "position:relative;display:block;box-sizing:border-box;overflow:scroll;margin:auto;border:1px;padding:1px;width:60%;top:1%", J.appendChild(u2).appendChild(l2);
            var e3 = ie.getComputedStyle(l2);
            n2 = "1%" !== e3.top, s2 = 12 === t2(e3.marginLeft), l2.style.right = "60%", o2 = 36 === t2(e3.right), r2 = 36 === t2(e3.width), l2.style.position = "absolute", i2 = 12 === t2(l2.offsetWidth / 3), J.removeChild(u2), l2 = null;
          }
        }
        function t2(e3) {
          return Math.round(parseFloat(e3));
        }
        var n2, r2, i2, o2, a2, s2, u2 = C.createElement("div"), l2 = C.createElement("div");
        l2.style && (l2.style.backgroundClip = "content-box", l2.cloneNode(true).style.backgroundClip = "", le.clearCloneStyle = "content-box" === l2.style.backgroundClip, ce.extend(le, { boxSizingReliable: function() {
          return e2(), r2;
        }, pixelBoxStyles: function() {
          return e2(), o2;
        }, pixelPosition: function() {
          return e2(), n2;
        }, reliableMarginLeft: function() {
          return e2(), s2;
        }, scrollboxSize: function() {
          return e2(), i2;
        }, reliableTrDimensions: function() {
          var e3, t3, n3, r3;
          return null == a2 && (e3 = C.createElement("table"), t3 = C.createElement("tr"), n3 = C.createElement("div"), e3.style.cssText = "position:absolute;left:-11111px;border-collapse:separate", t3.style.cssText = "box-sizing:content-box;border:1px solid", t3.style.height = "1px", n3.style.height = "9px", n3.style.display = "block", J.appendChild(e3).appendChild(t3).appendChild(n3), r3 = ie.getComputedStyle(t3), a2 = parseInt(r3.height, 10) + parseInt(r3.borderTopWidth, 10) + parseInt(r3.borderBottomWidth, 10) === t3.offsetHeight, J.removeChild(e3)), a2;
        } }));
      })();
      var Qe = ["Webkit", "Moz", "ms"], Je = C.createElement("div").style, Ke = {};
      function Ze(e2) {
        var t2 = ce.cssProps[e2] || Ke[e2];
        return t2 || (e2 in Je ? e2 : Ke[e2] = (function(e3) {
          var t3 = e3[0].toUpperCase() + e3.slice(1), n2 = Qe.length;
          while (n2--) if ((e3 = Qe[n2] + t3) in Je) return e3;
        })(e2) || e2);
      }
      var et = /^(none|table(?!-c[ea]).+)/, tt = { position: "absolute", visibility: "hidden", display: "block" }, nt = { letterSpacing: "0", fontWeight: "400" };
      function rt(e2, t2, n2) {
        var r2 = Y.exec(t2);
        return r2 ? Math.max(0, r2[2] - (n2 || 0)) + (r2[3] || "px") : t2;
      }
      function it(e2, t2, n2, r2, i2, o2) {
        var a2 = "width" === t2 ? 1 : 0, s2 = 0, u2 = 0, l2 = 0;
        if (n2 === (r2 ? "border" : "content")) return 0;
        for (; a2 < 4; a2 += 2) "margin" === n2 && (l2 += ce.css(e2, n2 + Q[a2], true, i2)), r2 ? ("content" === n2 && (u2 -= ce.css(e2, "padding" + Q[a2], true, i2)), "margin" !== n2 && (u2 -= ce.css(e2, "border" + Q[a2] + "Width", true, i2))) : (u2 += ce.css(e2, "padding" + Q[a2], true, i2), "padding" !== n2 ? u2 += ce.css(e2, "border" + Q[a2] + "Width", true, i2) : s2 += ce.css(e2, "border" + Q[a2] + "Width", true, i2));
        return !r2 && 0 <= o2 && (u2 += Math.max(0, Math.ceil(e2["offset" + t2[0].toUpperCase() + t2.slice(1)] - o2 - u2 - s2 - 0.5)) || 0), u2 + l2;
      }
      function ot(e2, t2, n2) {
        var r2 = Xe(e2), i2 = (!le.boxSizingReliable() || n2) && "border-box" === ce.css(e2, "boxSizing", false, r2), o2 = i2, a2 = Ge(e2, t2, r2), s2 = "offset" + t2[0].toUpperCase() + t2.slice(1);
        if (_e.test(a2)) {
          if (!n2) return a2;
          a2 = "auto";
        }
        return (!le.boxSizingReliable() && i2 || !le.reliableTrDimensions() && fe(e2, "tr") || "auto" === a2 || !parseFloat(a2) && "inline" === ce.css(e2, "display", false, r2)) && e2.getClientRects().length && (i2 = "border-box" === ce.css(e2, "boxSizing", false, r2), (o2 = s2 in e2) && (a2 = e2[s2])), (a2 = parseFloat(a2) || 0) + it(e2, t2, n2 || (i2 ? "border" : "content"), o2, r2, a2) + "px";
      }
      function at(e2, t2, n2, r2, i2) {
        return new at.prototype.init(e2, t2, n2, r2, i2);
      }
      ce.extend({ cssHooks: { opacity: { get: function(e2, t2) {
        if (t2) {
          var n2 = Ge(e2, "opacity");
          return "" === n2 ? "1" : n2;
        }
      } } }, cssNumber: { animationIterationCount: true, aspectRatio: true, borderImageSlice: true, columnCount: true, flexGrow: true, flexShrink: true, fontWeight: true, gridArea: true, gridColumn: true, gridColumnEnd: true, gridColumnStart: true, gridRow: true, gridRowEnd: true, gridRowStart: true, lineHeight: true, opacity: true, order: true, orphans: true, scale: true, widows: true, zIndex: true, zoom: true, fillOpacity: true, floodOpacity: true, stopOpacity: true, strokeMiterlimit: true, strokeOpacity: true }, cssProps: {}, style: function(e2, t2, n2, r2) {
        if (e2 && 3 !== e2.nodeType && 8 !== e2.nodeType && e2.style) {
          var i2, o2, a2, s2 = F(t2), u2 = ze.test(t2), l2 = e2.style;
          if (u2 || (t2 = Ze(s2)), a2 = ce.cssHooks[t2] || ce.cssHooks[s2], void 0 === n2) return a2 && "get" in a2 && void 0 !== (i2 = a2.get(e2, false, r2)) ? i2 : l2[t2];
          "string" === (o2 = typeof n2) && (i2 = Y.exec(n2)) && i2[1] && (n2 = te(e2, t2, i2), o2 = "number"), null != n2 && n2 == n2 && ("number" !== o2 || u2 || (n2 += i2 && i2[3] || (ce.cssNumber[s2] ? "" : "px")), le.clearCloneStyle || "" !== n2 || 0 !== t2.indexOf("background") || (l2[t2] = "inherit"), a2 && "set" in a2 && void 0 === (n2 = a2.set(e2, n2, r2)) || (u2 ? l2.setProperty(t2, n2) : l2[t2] = n2));
        }
      }, css: function(e2, t2, n2, r2) {
        var i2, o2, a2, s2 = F(t2);
        return ze.test(t2) || (t2 = Ze(s2)), (a2 = ce.cssHooks[t2] || ce.cssHooks[s2]) && "get" in a2 && (i2 = a2.get(e2, true, n2)), void 0 === i2 && (i2 = Ge(e2, t2, r2)), "normal" === i2 && t2 in nt && (i2 = nt[t2]), "" === n2 || n2 ? (o2 = parseFloat(i2), true === n2 || isFinite(o2) ? o2 || 0 : i2) : i2;
      } }), ce.each(["height", "width"], function(e2, u2) {
        ce.cssHooks[u2] = { get: function(e3, t2, n2) {
          if (t2) return !et.test(ce.css(e3, "display")) || e3.getClientRects().length && e3.getBoundingClientRect().width ? ot(e3, u2, n2) : Ue(e3, tt, function() {
            return ot(e3, u2, n2);
          });
        }, set: function(e3, t2, n2) {
          var r2, i2 = Xe(e3), o2 = !le.scrollboxSize() && "absolute" === i2.position, a2 = (o2 || n2) && "border-box" === ce.css(e3, "boxSizing", false, i2), s2 = n2 ? it(e3, u2, n2, a2, i2) : 0;
          return a2 && o2 && (s2 -= Math.ceil(e3["offset" + u2[0].toUpperCase() + u2.slice(1)] - parseFloat(i2[u2]) - it(e3, u2, "border", false, i2) - 0.5)), s2 && (r2 = Y.exec(t2)) && "px" !== (r2[3] || "px") && (e3.style[u2] = t2, t2 = ce.css(e3, u2)), rt(0, t2, s2);
        } };
      }), ce.cssHooks.marginLeft = Ye(le.reliableMarginLeft, function(e2, t2) {
        if (t2) return (parseFloat(Ge(e2, "marginLeft")) || e2.getBoundingClientRect().left - Ue(e2, { marginLeft: 0 }, function() {
          return e2.getBoundingClientRect().left;
        })) + "px";
      }), ce.each({ margin: "", padding: "", border: "Width" }, function(i2, o2) {
        ce.cssHooks[i2 + o2] = { expand: function(e2) {
          for (var t2 = 0, n2 = {}, r2 = "string" == typeof e2 ? e2.split(" ") : [e2]; t2 < 4; t2++) n2[i2 + Q[t2] + o2] = r2[t2] || r2[t2 - 2] || r2[0];
          return n2;
        } }, "margin" !== i2 && (ce.cssHooks[i2 + o2].set = rt);
      }), ce.fn.extend({ css: function(e2, t2) {
        return M(this, function(e3, t3, n2) {
          var r2, i2, o2 = {}, a2 = 0;
          if (Array.isArray(t3)) {
            for (r2 = Xe(e3), i2 = t3.length; a2 < i2; a2++) o2[t3[a2]] = ce.css(e3, t3[a2], false, r2);
            return o2;
          }
          return void 0 !== n2 ? ce.style(e3, t3, n2) : ce.css(e3, t3);
        }, e2, t2, 1 < arguments.length);
      } }), ((ce.Tween = at).prototype = { constructor: at, init: function(e2, t2, n2, r2, i2, o2) {
        this.elem = e2, this.prop = n2, this.easing = i2 || ce.easing._default, this.options = t2, this.start = this.now = this.cur(), this.end = r2, this.unit = o2 || (ce.cssNumber[n2] ? "" : "px");
      }, cur: function() {
        var e2 = at.propHooks[this.prop];
        return e2 && e2.get ? e2.get(this) : at.propHooks._default.get(this);
      }, run: function(e2) {
        var t2, n2 = at.propHooks[this.prop];
        return this.options.duration ? this.pos = t2 = ce.easing[this.easing](e2, this.options.duration * e2, 0, 1, this.options.duration) : this.pos = t2 = e2, this.now = (this.end - this.start) * t2 + this.start, this.options.step && this.options.step.call(this.elem, this.now, this), n2 && n2.set ? n2.set(this) : at.propHooks._default.set(this), this;
      } }).init.prototype = at.prototype, (at.propHooks = { _default: { get: function(e2) {
        var t2;
        return 1 !== e2.elem.nodeType || null != e2.elem[e2.prop] && null == e2.elem.style[e2.prop] ? e2.elem[e2.prop] : (t2 = ce.css(e2.elem, e2.prop, "")) && "auto" !== t2 ? t2 : 0;
      }, set: function(e2) {
        ce.fx.step[e2.prop] ? ce.fx.step[e2.prop](e2) : 1 !== e2.elem.nodeType || !ce.cssHooks[e2.prop] && null == e2.elem.style[Ze(e2.prop)] ? e2.elem[e2.prop] = e2.now : ce.style(e2.elem, e2.prop, e2.now + e2.unit);
      } } }).scrollTop = at.propHooks.scrollLeft = { set: function(e2) {
        e2.elem.nodeType && e2.elem.parentNode && (e2.elem[e2.prop] = e2.now);
      } }, ce.easing = { linear: function(e2) {
        return e2;
      }, swing: function(e2) {
        return 0.5 - Math.cos(e2 * Math.PI) / 2;
      }, _default: "swing" }, ce.fx = at.prototype.init, ce.fx.step = {};
      var st, ut, lt, ct, ft = /^(?:toggle|show|hide)$/, pt = /queueHooks$/;
      function dt() {
        ut && (false === C.hidden && ie.requestAnimationFrame ? ie.requestAnimationFrame(dt) : ie.setTimeout(dt, ce.fx.interval), ce.fx.tick());
      }
      function ht() {
        return ie.setTimeout(function() {
          st = void 0;
        }), st = Date.now();
      }
      function gt(e2, t2) {
        var n2, r2 = 0, i2 = { height: e2 };
        for (t2 = t2 ? 1 : 0; r2 < 4; r2 += 2 - t2) i2["margin" + (n2 = Q[r2])] = i2["padding" + n2] = e2;
        return t2 && (i2.opacity = i2.width = e2), i2;
      }
      function vt(e2, t2, n2) {
        for (var r2, i2 = (yt.tweeners[t2] || []).concat(yt.tweeners["*"]), o2 = 0, a2 = i2.length; o2 < a2; o2++) if (r2 = i2[o2].call(n2, t2, e2)) return r2;
      }
      function yt(o2, e2, t2) {
        var n2, a2, r2 = 0, i2 = yt.prefilters.length, s2 = ce.Deferred().always(function() {
          delete u2.elem;
        }), u2 = function() {
          if (a2) return false;
          for (var e3 = st || ht(), t3 = Math.max(0, l2.startTime + l2.duration - e3), n3 = 1 - (t3 / l2.duration || 0), r3 = 0, i3 = l2.tweens.length; r3 < i3; r3++) l2.tweens[r3].run(n3);
          return s2.notifyWith(o2, [l2, n3, t3]), n3 < 1 && i3 ? t3 : (i3 || s2.notifyWith(o2, [l2, 1, 0]), s2.resolveWith(o2, [l2]), false);
        }, l2 = s2.promise({ elem: o2, props: ce.extend({}, e2), opts: ce.extend(true, { specialEasing: {}, easing: ce.easing._default }, t2), originalProperties: e2, originalOptions: t2, startTime: st || ht(), duration: t2.duration, tweens: [], createTween: function(e3, t3) {
          var n3 = ce.Tween(o2, l2.opts, e3, t3, l2.opts.specialEasing[e3] || l2.opts.easing);
          return l2.tweens.push(n3), n3;
        }, stop: function(e3) {
          var t3 = 0, n3 = e3 ? l2.tweens.length : 0;
          if (a2) return this;
          for (a2 = true; t3 < n3; t3++) l2.tweens[t3].run(1);
          return e3 ? (s2.notifyWith(o2, [l2, 1, 0]), s2.resolveWith(o2, [l2, e3])) : s2.rejectWith(o2, [l2, e3]), this;
        } }), c2 = l2.props;
        for (!(function(e3, t3) {
          var n3, r3, i3, o3, a3;
          for (n3 in e3) if (i3 = t3[r3 = F(n3)], o3 = e3[n3], Array.isArray(o3) && (i3 = o3[1], o3 = e3[n3] = o3[0]), n3 !== r3 && (e3[r3] = o3, delete e3[n3]), (a3 = ce.cssHooks[r3]) && "expand" in a3) for (n3 in o3 = a3.expand(o3), delete e3[r3], o3) n3 in e3 || (e3[n3] = o3[n3], t3[n3] = i3);
          else t3[r3] = i3;
        })(c2, l2.opts.specialEasing); r2 < i2; r2++) if (n2 = yt.prefilters[r2].call(l2, o2, c2, l2.opts)) return v(n2.stop) && (ce._queueHooks(l2.elem, l2.opts.queue).stop = n2.stop.bind(n2)), n2;
        return ce.map(c2, vt, l2), v(l2.opts.start) && l2.opts.start.call(o2, l2), l2.progress(l2.opts.progress).done(l2.opts.done, l2.opts.complete).fail(l2.opts.fail).always(l2.opts.always), ce.fx.timer(ce.extend(u2, { elem: o2, anim: l2, queue: l2.opts.queue })), l2;
      }
      ce.Animation = ce.extend(yt, { tweeners: { "*": [function(e2, t2) {
        var n2 = this.createTween(e2, t2);
        return te(n2.elem, e2, Y.exec(t2), n2), n2;
      }] }, tweener: function(e2, t2) {
        v(e2) ? (t2 = e2, e2 = ["*"]) : e2 = e2.match(D);
        for (var n2, r2 = 0, i2 = e2.length; r2 < i2; r2++) n2 = e2[r2], yt.tweeners[n2] = yt.tweeners[n2] || [], yt.tweeners[n2].unshift(t2);
      }, prefilters: [function(e2, t2, n2) {
        var r2, i2, o2, a2, s2, u2, l2, c2, f2 = "width" in t2 || "height" in t2, p2 = this, d2 = {}, h2 = e2.style, g2 = e2.nodeType && ee(e2), v2 = _.get(e2, "fxshow");
        for (r2 in n2.queue || (null == (a2 = ce._queueHooks(e2, "fx")).unqueued && (a2.unqueued = 0, s2 = a2.empty.fire, a2.empty.fire = function() {
          a2.unqueued || s2();
        }), a2.unqueued++, p2.always(function() {
          p2.always(function() {
            a2.unqueued--, ce.queue(e2, "fx").length || a2.empty.fire();
          });
        })), t2) if (i2 = t2[r2], ft.test(i2)) {
          if (delete t2[r2], o2 = o2 || "toggle" === i2, i2 === (g2 ? "hide" : "show")) {
            if ("show" !== i2 || !v2 || void 0 === v2[r2]) continue;
            g2 = true;
          }
          d2[r2] = v2 && v2[r2] || ce.style(e2, r2);
        }
        if ((u2 = !ce.isEmptyObject(t2)) || !ce.isEmptyObject(d2)) for (r2 in f2 && 1 === e2.nodeType && (n2.overflow = [h2.overflow, h2.overflowX, h2.overflowY], null == (l2 = v2 && v2.display) && (l2 = _.get(e2, "display")), "none" === (c2 = ce.css(e2, "display")) && (l2 ? c2 = l2 : (re([e2], true), l2 = e2.style.display || l2, c2 = ce.css(e2, "display"), re([e2]))), ("inline" === c2 || "inline-block" === c2 && null != l2) && "none" === ce.css(e2, "float") && (u2 || (p2.done(function() {
          h2.display = l2;
        }), null == l2 && (c2 = h2.display, l2 = "none" === c2 ? "" : c2)), h2.display = "inline-block")), n2.overflow && (h2.overflow = "hidden", p2.always(function() {
          h2.overflow = n2.overflow[0], h2.overflowX = n2.overflow[1], h2.overflowY = n2.overflow[2];
        })), u2 = false, d2) u2 || (v2 ? "hidden" in v2 && (g2 = v2.hidden) : v2 = _.access(e2, "fxshow", { display: l2 }), o2 && (v2.hidden = !g2), g2 && re([e2], true), p2.done(function() {
          for (r2 in g2 || re([e2]), _.remove(e2, "fxshow"), d2) ce.style(e2, r2, d2[r2]);
        })), u2 = vt(g2 ? v2[r2] : 0, r2, p2), r2 in v2 || (v2[r2] = u2.start, g2 && (u2.end = u2.start, u2.start = 0));
      }], prefilter: function(e2, t2) {
        t2 ? yt.prefilters.unshift(e2) : yt.prefilters.push(e2);
      } }), ce.speed = function(e2, t2, n2) {
        var r2 = e2 && "object" == typeof e2 ? ce.extend({}, e2) : { complete: n2 || !n2 && t2 || v(e2) && e2, duration: e2, easing: n2 && t2 || t2 && !v(t2) && t2 };
        return ce.fx.off ? r2.duration = 0 : "number" != typeof r2.duration && (r2.duration in ce.fx.speeds ? r2.duration = ce.fx.speeds[r2.duration] : r2.duration = ce.fx.speeds._default), null != r2.queue && true !== r2.queue || (r2.queue = "fx"), r2.old = r2.complete, r2.complete = function() {
          v(r2.old) && r2.old.call(this), r2.queue && ce.dequeue(this, r2.queue);
        }, r2;
      }, ce.fn.extend({ fadeTo: function(e2, t2, n2, r2) {
        return this.filter(ee).css("opacity", 0).show().end().animate({ opacity: t2 }, e2, n2, r2);
      }, animate: function(t2, e2, n2, r2) {
        var i2 = ce.isEmptyObject(t2), o2 = ce.speed(e2, n2, r2), a2 = function() {
          var e3 = yt(this, ce.extend({}, t2), o2);
          (i2 || _.get(this, "finish")) && e3.stop(true);
        };
        return a2.finish = a2, i2 || false === o2.queue ? this.each(a2) : this.queue(o2.queue, a2);
      }, stop: function(i2, e2, o2) {
        var a2 = function(e3) {
          var t2 = e3.stop;
          delete e3.stop, t2(o2);
        };
        return "string" != typeof i2 && (o2 = e2, e2 = i2, i2 = void 0), e2 && this.queue(i2 || "fx", []), this.each(function() {
          var e3 = true, t2 = null != i2 && i2 + "queueHooks", n2 = ce.timers, r2 = _.get(this);
          if (t2) r2[t2] && r2[t2].stop && a2(r2[t2]);
          else for (t2 in r2) r2[t2] && r2[t2].stop && pt.test(t2) && a2(r2[t2]);
          for (t2 = n2.length; t2--; ) n2[t2].elem !== this || null != i2 && n2[t2].queue !== i2 || (n2[t2].anim.stop(o2), e3 = false, n2.splice(t2, 1));
          !e3 && o2 || ce.dequeue(this, i2);
        });
      }, finish: function(a2) {
        return false !== a2 && (a2 = a2 || "fx"), this.each(function() {
          var e2, t2 = _.get(this), n2 = t2[a2 + "queue"], r2 = t2[a2 + "queueHooks"], i2 = ce.timers, o2 = n2 ? n2.length : 0;
          for (t2.finish = true, ce.queue(this, a2, []), r2 && r2.stop && r2.stop.call(this, true), e2 = i2.length; e2--; ) i2[e2].elem === this && i2[e2].queue === a2 && (i2[e2].anim.stop(true), i2.splice(e2, 1));
          for (e2 = 0; e2 < o2; e2++) n2[e2] && n2[e2].finish && n2[e2].finish.call(this);
          delete t2.finish;
        });
      } }), ce.each(["toggle", "show", "hide"], function(e2, r2) {
        var i2 = ce.fn[r2];
        ce.fn[r2] = function(e3, t2, n2) {
          return null == e3 || "boolean" == typeof e3 ? i2.apply(this, arguments) : this.animate(gt(r2, true), e3, t2, n2);
        };
      }), ce.each({ slideDown: gt("show"), slideUp: gt("hide"), slideToggle: gt("toggle"), fadeIn: { opacity: "show" }, fadeOut: { opacity: "hide" }, fadeToggle: { opacity: "toggle" } }, function(e2, r2) {
        ce.fn[e2] = function(e3, t2, n2) {
          return this.animate(r2, e3, t2, n2);
        };
      }), ce.timers = [], ce.fx.tick = function() {
        var e2, t2 = 0, n2 = ce.timers;
        for (st = Date.now(); t2 < n2.length; t2++) (e2 = n2[t2])() || n2[t2] !== e2 || n2.splice(t2--, 1);
        n2.length || ce.fx.stop(), st = void 0;
      }, ce.fx.timer = function(e2) {
        ce.timers.push(e2), ce.fx.start();
      }, ce.fx.interval = 13, ce.fx.start = function() {
        ut || (ut = true, dt());
      }, ce.fx.stop = function() {
        ut = null;
      }, ce.fx.speeds = { slow: 600, fast: 200, _default: 400 }, ce.fn.delay = function(r2, e2) {
        return r2 = ce.fx && ce.fx.speeds[r2] || r2, e2 = e2 || "fx", this.queue(e2, function(e3, t2) {
          var n2 = ie.setTimeout(e3, r2);
          t2.stop = function() {
            ie.clearTimeout(n2);
          };
        });
      }, lt = C.createElement("input"), ct = C.createElement("select").appendChild(C.createElement("option")), lt.type = "checkbox", le.checkOn = "" !== lt.value, le.optSelected = ct.selected, (lt = C.createElement("input")).value = "t", lt.type = "radio", le.radioValue = "t" === lt.value;
      var mt, xt = ce.expr.attrHandle;
      ce.fn.extend({ attr: function(e2, t2) {
        return M(this, ce.attr, e2, t2, 1 < arguments.length);
      }, removeAttr: function(e2) {
        return this.each(function() {
          ce.removeAttr(this, e2);
        });
      } }), ce.extend({ attr: function(e2, t2, n2) {
        var r2, i2, o2 = e2.nodeType;
        if (3 !== o2 && 8 !== o2 && 2 !== o2) return "undefined" == typeof e2.getAttribute ? ce.prop(e2, t2, n2) : (1 === o2 && ce.isXMLDoc(e2) || (i2 = ce.attrHooks[t2.toLowerCase()] || (ce.expr.match.bool.test(t2) ? mt : void 0)), void 0 !== n2 ? null === n2 ? void ce.removeAttr(e2, t2) : i2 && "set" in i2 && void 0 !== (r2 = i2.set(e2, n2, t2)) ? r2 : (e2.setAttribute(t2, n2 + ""), n2) : i2 && "get" in i2 && null !== (r2 = i2.get(e2, t2)) ? r2 : null == (r2 = ce.find.attr(e2, t2)) ? void 0 : r2);
      }, attrHooks: { type: { set: function(e2, t2) {
        if (!le.radioValue && "radio" === t2 && fe(e2, "input")) {
          var n2 = e2.value;
          return e2.setAttribute("type", t2), n2 && (e2.value = n2), t2;
        }
      } } }, removeAttr: function(e2, t2) {
        var n2, r2 = 0, i2 = t2 && t2.match(D);
        if (i2 && 1 === e2.nodeType) while (n2 = i2[r2++]) e2.removeAttribute(n2);
      } }), mt = { set: function(e2, t2, n2) {
        return false === t2 ? ce.removeAttr(e2, n2) : e2.setAttribute(n2, n2), n2;
      } }, ce.each(ce.expr.match.bool.source.match(/\w+/g), function(e2, t2) {
        var a2 = xt[t2] || ce.find.attr;
        xt[t2] = function(e3, t3, n2) {
          var r2, i2, o2 = t3.toLowerCase();
          return n2 || (i2 = xt[o2], xt[o2] = r2, r2 = null != a2(e3, t3, n2) ? o2 : null, xt[o2] = i2), r2;
        };
      });
      var bt = /^(?:input|select|textarea|button)$/i, wt = /^(?:a|area)$/i;
      function Tt(e2) {
        return (e2.match(D) || []).join(" ");
      }
      function Ct(e2) {
        return e2.getAttribute && e2.getAttribute("class") || "";
      }
      function kt(e2) {
        return Array.isArray(e2) ? e2 : "string" == typeof e2 && e2.match(D) || [];
      }
      ce.fn.extend({ prop: function(e2, t2) {
        return M(this, ce.prop, e2, t2, 1 < arguments.length);
      }, removeProp: function(e2) {
        return this.each(function() {
          delete this[ce.propFix[e2] || e2];
        });
      } }), ce.extend({ prop: function(e2, t2, n2) {
        var r2, i2, o2 = e2.nodeType;
        if (3 !== o2 && 8 !== o2 && 2 !== o2) return 1 === o2 && ce.isXMLDoc(e2) || (t2 = ce.propFix[t2] || t2, i2 = ce.propHooks[t2]), void 0 !== n2 ? i2 && "set" in i2 && void 0 !== (r2 = i2.set(e2, n2, t2)) ? r2 : e2[t2] = n2 : i2 && "get" in i2 && null !== (r2 = i2.get(e2, t2)) ? r2 : e2[t2];
      }, propHooks: { tabIndex: { get: function(e2) {
        var t2 = ce.find.attr(e2, "tabindex");
        return t2 ? parseInt(t2, 10) : bt.test(e2.nodeName) || wt.test(e2.nodeName) && e2.href ? 0 : -1;
      } } }, propFix: { "for": "htmlFor", "class": "className" } }), le.optSelected || (ce.propHooks.selected = { get: function(e2) {
        var t2 = e2.parentNode;
        return t2 && t2.parentNode && t2.parentNode.selectedIndex, null;
      }, set: function(e2) {
        var t2 = e2.parentNode;
        t2 && (t2.selectedIndex, t2.parentNode && t2.parentNode.selectedIndex);
      } }), ce.each(["tabIndex", "readOnly", "maxLength", "cellSpacing", "cellPadding", "rowSpan", "colSpan", "useMap", "frameBorder", "contentEditable"], function() {
        ce.propFix[this.toLowerCase()] = this;
      }), ce.fn.extend({ addClass: function(t2) {
        var e2, n2, r2, i2, o2, a2;
        return v(t2) ? this.each(function(e3) {
          ce(this).addClass(t2.call(this, e3, Ct(this)));
        }) : (e2 = kt(t2)).length ? this.each(function() {
          if (r2 = Ct(this), n2 = 1 === this.nodeType && " " + Tt(r2) + " ") {
            for (o2 = 0; o2 < e2.length; o2++) i2 = e2[o2], n2.indexOf(" " + i2 + " ") < 0 && (n2 += i2 + " ");
            a2 = Tt(n2), r2 !== a2 && this.setAttribute("class", a2);
          }
        }) : this;
      }, removeClass: function(t2) {
        var e2, n2, r2, i2, o2, a2;
        return v(t2) ? this.each(function(e3) {
          ce(this).removeClass(t2.call(this, e3, Ct(this)));
        }) : arguments.length ? (e2 = kt(t2)).length ? this.each(function() {
          if (r2 = Ct(this), n2 = 1 === this.nodeType && " " + Tt(r2) + " ") {
            for (o2 = 0; o2 < e2.length; o2++) {
              i2 = e2[o2];
              while (-1 < n2.indexOf(" " + i2 + " ")) n2 = n2.replace(" " + i2 + " ", " ");
            }
            a2 = Tt(n2), r2 !== a2 && this.setAttribute("class", a2);
          }
        }) : this : this.attr("class", "");
      }, toggleClass: function(t2, n2) {
        var e2, r2, i2, o2, a2 = typeof t2, s2 = "string" === a2 || Array.isArray(t2);
        return v(t2) ? this.each(function(e3) {
          ce(this).toggleClass(t2.call(this, e3, Ct(this), n2), n2);
        }) : "boolean" == typeof n2 && s2 ? n2 ? this.addClass(t2) : this.removeClass(t2) : (e2 = kt(t2), this.each(function() {
          if (s2) for (o2 = ce(this), i2 = 0; i2 < e2.length; i2++) r2 = e2[i2], o2.hasClass(r2) ? o2.removeClass(r2) : o2.addClass(r2);
          else void 0 !== t2 && "boolean" !== a2 || ((r2 = Ct(this)) && _.set(this, "__className__", r2), this.setAttribute && this.setAttribute("class", r2 || false === t2 ? "" : _.get(this, "__className__") || ""));
        }));
      }, hasClass: function(e2) {
        var t2, n2, r2 = 0;
        t2 = " " + e2 + " ";
        while (n2 = this[r2++]) if (1 === n2.nodeType && -1 < (" " + Tt(Ct(n2)) + " ").indexOf(t2)) return true;
        return false;
      } });
      var St = /\r/g;
      ce.fn.extend({ val: function(n2) {
        var r2, e2, i2, t2 = this[0];
        return arguments.length ? (i2 = v(n2), this.each(function(e3) {
          var t3;
          1 === this.nodeType && (null == (t3 = i2 ? n2.call(this, e3, ce(this).val()) : n2) ? t3 = "" : "number" == typeof t3 ? t3 += "" : Array.isArray(t3) && (t3 = ce.map(t3, function(e4) {
            return null == e4 ? "" : e4 + "";
          })), (r2 = ce.valHooks[this.type] || ce.valHooks[this.nodeName.toLowerCase()]) && "set" in r2 && void 0 !== r2.set(this, t3, "value") || (this.value = t3));
        })) : t2 ? (r2 = ce.valHooks[t2.type] || ce.valHooks[t2.nodeName.toLowerCase()]) && "get" in r2 && void 0 !== (e2 = r2.get(t2, "value")) ? e2 : "string" == typeof (e2 = t2.value) ? e2.replace(St, "") : null == e2 ? "" : e2 : void 0;
      } }), ce.extend({ valHooks: { option: { get: function(e2) {
        var t2 = ce.find.attr(e2, "value");
        return null != t2 ? t2 : Tt(ce.text(e2));
      } }, select: { get: function(e2) {
        var t2, n2, r2, i2 = e2.options, o2 = e2.selectedIndex, a2 = "select-one" === e2.type, s2 = a2 ? null : [], u2 = a2 ? o2 + 1 : i2.length;
        for (r2 = o2 < 0 ? u2 : a2 ? o2 : 0; r2 < u2; r2++) if (((n2 = i2[r2]).selected || r2 === o2) && !n2.disabled && (!n2.parentNode.disabled || !fe(n2.parentNode, "optgroup"))) {
          if (t2 = ce(n2).val(), a2) return t2;
          s2.push(t2);
        }
        return s2;
      }, set: function(e2, t2) {
        var n2, r2, i2 = e2.options, o2 = ce.makeArray(t2), a2 = i2.length;
        while (a2--) ((r2 = i2[a2]).selected = -1 < ce.inArray(ce.valHooks.option.get(r2), o2)) && (n2 = true);
        return n2 || (e2.selectedIndex = -1), o2;
      } } } }), ce.each(["radio", "checkbox"], function() {
        ce.valHooks[this] = { set: function(e2, t2) {
          if (Array.isArray(t2)) return e2.checked = -1 < ce.inArray(ce(e2).val(), t2);
        } }, le.checkOn || (ce.valHooks[this].get = function(e2) {
          return null === e2.getAttribute("value") ? "on" : e2.value;
        });
      });
      var Et = ie.location, jt = { guid: Date.now() }, At = /\?/;
      ce.parseXML = function(e2) {
        var t2, n2;
        if (!e2 || "string" != typeof e2) return null;
        try {
          t2 = new ie.DOMParser().parseFromString(e2, "text/xml");
        } catch (e3) {
        }
        return n2 = t2 && t2.getElementsByTagName("parsererror")[0], t2 && !n2 || ce.error("Invalid XML: " + (n2 ? ce.map(n2.childNodes, function(e3) {
          return e3.textContent;
        }).join("\n") : e2)), t2;
      };
      var Dt = /^(?:focusinfocus|focusoutblur)$/, Nt = function(e2) {
        e2.stopPropagation();
      };
      ce.extend(ce.event, { trigger: function(e2, t2, n2, r2) {
        var i2, o2, a2, s2, u2, l2, c2, f2, p2 = [n2 || C], d2 = ue.call(e2, "type") ? e2.type : e2, h2 = ue.call(e2, "namespace") ? e2.namespace.split(".") : [];
        if (o2 = f2 = a2 = n2 = n2 || C, 3 !== n2.nodeType && 8 !== n2.nodeType && !Dt.test(d2 + ce.event.triggered) && (-1 < d2.indexOf(".") && (d2 = (h2 = d2.split(".")).shift(), h2.sort()), u2 = d2.indexOf(":") < 0 && "on" + d2, (e2 = e2[ce.expando] ? e2 : new ce.Event(d2, "object" == typeof e2 && e2)).isTrigger = r2 ? 2 : 3, e2.namespace = h2.join("."), e2.rnamespace = e2.namespace ? new RegExp("(^|\\.)" + h2.join("\\.(?:.*\\.|)") + "(\\.|$)") : null, e2.result = void 0, e2.target || (e2.target = n2), t2 = null == t2 ? [e2] : ce.makeArray(t2, [e2]), c2 = ce.event.special[d2] || {}, r2 || !c2.trigger || false !== c2.trigger.apply(n2, t2))) {
          if (!r2 && !c2.noBubble && !y(n2)) {
            for (s2 = c2.delegateType || d2, Dt.test(s2 + d2) || (o2 = o2.parentNode); o2; o2 = o2.parentNode) p2.push(o2), a2 = o2;
            a2 === (n2.ownerDocument || C) && p2.push(a2.defaultView || a2.parentWindow || ie);
          }
          i2 = 0;
          while ((o2 = p2[i2++]) && !e2.isPropagationStopped()) f2 = o2, e2.type = 1 < i2 ? s2 : c2.bindType || d2, (l2 = (_.get(o2, "events") || /* @__PURE__ */ Object.create(null))[e2.type] && _.get(o2, "handle")) && l2.apply(o2, t2), (l2 = u2 && o2[u2]) && l2.apply && $(o2) && (e2.result = l2.apply(o2, t2), false === e2.result && e2.preventDefault());
          return e2.type = d2, r2 || e2.isDefaultPrevented() || c2._default && false !== c2._default.apply(p2.pop(), t2) || !$(n2) || u2 && v(n2[d2]) && !y(n2) && ((a2 = n2[u2]) && (n2[u2] = null), ce.event.triggered = d2, e2.isPropagationStopped() && f2.addEventListener(d2, Nt), n2[d2](), e2.isPropagationStopped() && f2.removeEventListener(d2, Nt), ce.event.triggered = void 0, a2 && (n2[u2] = a2)), e2.result;
        }
      }, simulate: function(e2, t2, n2) {
        var r2 = ce.extend(new ce.Event(), n2, { type: e2, isSimulated: true });
        ce.event.trigger(r2, null, t2);
      } }), ce.fn.extend({ trigger: function(e2, t2) {
        return this.each(function() {
          ce.event.trigger(e2, t2, this);
        });
      }, triggerHandler: function(e2, t2) {
        var n2 = this[0];
        if (n2) return ce.event.trigger(e2, t2, n2, true);
      } });
      var qt = /\[\]$/, Lt = /\r?\n/g, Ht = /^(?:submit|button|image|reset|file)$/i, Ot = /^(?:input|select|textarea|keygen)/i;
      function Pt(n2, e2, r2, i2) {
        var t2;
        if (Array.isArray(e2)) ce.each(e2, function(e3, t3) {
          r2 || qt.test(n2) ? i2(n2, t3) : Pt(n2 + "[" + ("object" == typeof t3 && null != t3 ? e3 : "") + "]", t3, r2, i2);
        });
        else if (r2 || "object" !== x(e2)) i2(n2, e2);
        else for (t2 in e2) Pt(n2 + "[" + t2 + "]", e2[t2], r2, i2);
      }
      ce.param = function(e2, t2) {
        var n2, r2 = [], i2 = function(e3, t3) {
          var n3 = v(t3) ? t3() : t3;
          r2[r2.length] = encodeURIComponent(e3) + "=" + encodeURIComponent(null == n3 ? "" : n3);
        };
        if (null == e2) return "";
        if (Array.isArray(e2) || e2.jquery && !ce.isPlainObject(e2)) ce.each(e2, function() {
          i2(this.name, this.value);
        });
        else for (n2 in e2) Pt(n2, e2[n2], t2, i2);
        return r2.join("&");
      }, ce.fn.extend({ serialize: function() {
        return ce.param(this.serializeArray());
      }, serializeArray: function() {
        return this.map(function() {
          var e2 = ce.prop(this, "elements");
          return e2 ? ce.makeArray(e2) : this;
        }).filter(function() {
          var e2 = this.type;
          return this.name && !ce(this).is(":disabled") && Ot.test(this.nodeName) && !Ht.test(e2) && (this.checked || !we.test(e2));
        }).map(function(e2, t2) {
          var n2 = ce(this).val();
          return null == n2 ? null : Array.isArray(n2) ? ce.map(n2, function(e3) {
            return { name: t2.name, value: e3.replace(Lt, "\r\n") };
          }) : { name: t2.name, value: n2.replace(Lt, "\r\n") };
        }).get();
      } });
      var Mt = /%20/g, Rt = /#.*$/, It = /([?&])_=[^&]*/, Wt = /^(.*?):[ \t]*([^\r\n]*)$/gm, Ft = /^(?:GET|HEAD)$/, $t = /^\/\//, Bt = {}, _t = {}, zt = "*/".concat("*"), Xt = C.createElement("a");
      function Ut(o2) {
        return function(e2, t2) {
          "string" != typeof e2 && (t2 = e2, e2 = "*");
          var n2, r2 = 0, i2 = e2.toLowerCase().match(D) || [];
          if (v(t2)) while (n2 = i2[r2++]) "+" === n2[0] ? (n2 = n2.slice(1) || "*", (o2[n2] = o2[n2] || []).unshift(t2)) : (o2[n2] = o2[n2] || []).push(t2);
        };
      }
      function Vt(t2, i2, o2, a2) {
        var s2 = {}, u2 = t2 === _t;
        function l2(e2) {
          var r2;
          return s2[e2] = true, ce.each(t2[e2] || [], function(e3, t3) {
            var n2 = t3(i2, o2, a2);
            return "string" != typeof n2 || u2 || s2[n2] ? u2 ? !(r2 = n2) : void 0 : (i2.dataTypes.unshift(n2), l2(n2), false);
          }), r2;
        }
        return l2(i2.dataTypes[0]) || !s2["*"] && l2("*");
      }
      function Gt(e2, t2) {
        var n2, r2, i2 = ce.ajaxSettings.flatOptions || {};
        for (n2 in t2) void 0 !== t2[n2] && ((i2[n2] ? e2 : r2 || (r2 = {}))[n2] = t2[n2]);
        return r2 && ce.extend(true, e2, r2), e2;
      }
      Xt.href = Et.href, ce.extend({ active: 0, lastModified: {}, etag: {}, ajaxSettings: { url: Et.href, type: "GET", isLocal: /^(?:about|app|app-storage|.+-extension|file|res|widget):$/.test(Et.protocol), global: true, processData: true, async: true, contentType: "application/x-www-form-urlencoded; charset=UTF-8", accepts: { "*": zt, text: "text/plain", html: "text/html", xml: "application/xml, text/xml", json: "application/json, text/javascript" }, contents: { xml: /\bxml\b/, html: /\bhtml/, json: /\bjson\b/ }, responseFields: { xml: "responseXML", text: "responseText", json: "responseJSON" }, converters: { "* text": String, "text html": true, "text json": JSON.parse, "text xml": ce.parseXML }, flatOptions: { url: true, context: true } }, ajaxSetup: function(e2, t2) {
        return t2 ? Gt(Gt(e2, ce.ajaxSettings), t2) : Gt(ce.ajaxSettings, e2);
      }, ajaxPrefilter: Ut(Bt), ajaxTransport: Ut(_t), ajax: function(e2, t2) {
        "object" == typeof e2 && (t2 = e2, e2 = void 0), t2 = t2 || {};
        var c2, f2, p2, n2, d2, r2, h2, g2, i2, o2, v2 = ce.ajaxSetup({}, t2), y2 = v2.context || v2, m2 = v2.context && (y2.nodeType || y2.jquery) ? ce(y2) : ce.event, x2 = ce.Deferred(), b2 = ce.Callbacks("once memory"), w2 = v2.statusCode || {}, a2 = {}, s2 = {}, u2 = "canceled", T2 = { readyState: 0, getResponseHeader: function(e3) {
          var t3;
          if (h2) {
            if (!n2) {
              n2 = {};
              while (t3 = Wt.exec(p2)) n2[t3[1].toLowerCase() + " "] = (n2[t3[1].toLowerCase() + " "] || []).concat(t3[2]);
            }
            t3 = n2[e3.toLowerCase() + " "];
          }
          return null == t3 ? null : t3.join(", ");
        }, getAllResponseHeaders: function() {
          return h2 ? p2 : null;
        }, setRequestHeader: function(e3, t3) {
          return null == h2 && (e3 = s2[e3.toLowerCase()] = s2[e3.toLowerCase()] || e3, a2[e3] = t3), this;
        }, overrideMimeType: function(e3) {
          return null == h2 && (v2.mimeType = e3), this;
        }, statusCode: function(e3) {
          var t3;
          if (e3) if (h2) T2.always(e3[T2.status]);
          else for (t3 in e3) w2[t3] = [w2[t3], e3[t3]];
          return this;
        }, abort: function(e3) {
          var t3 = e3 || u2;
          return c2 && c2.abort(t3), l2(0, t3), this;
        } };
        if (x2.promise(T2), v2.url = ((e2 || v2.url || Et.href) + "").replace($t, Et.protocol + "//"), v2.type = t2.method || t2.type || v2.method || v2.type, v2.dataTypes = (v2.dataType || "*").toLowerCase().match(D) || [""], null == v2.crossDomain) {
          r2 = C.createElement("a");
          try {
            r2.href = v2.url, r2.href = r2.href, v2.crossDomain = Xt.protocol + "//" + Xt.host != r2.protocol + "//" + r2.host;
          } catch (e3) {
            v2.crossDomain = true;
          }
        }
        if (v2.data && v2.processData && "string" != typeof v2.data && (v2.data = ce.param(v2.data, v2.traditional)), Vt(Bt, v2, t2, T2), h2) return T2;
        for (i2 in (g2 = ce.event && v2.global) && 0 == ce.active++ && ce.event.trigger("ajaxStart"), v2.type = v2.type.toUpperCase(), v2.hasContent = !Ft.test(v2.type), f2 = v2.url.replace(Rt, ""), v2.hasContent ? v2.data && v2.processData && 0 === (v2.contentType || "").indexOf("application/x-www-form-urlencoded") && (v2.data = v2.data.replace(Mt, "+")) : (o2 = v2.url.slice(f2.length), v2.data && (v2.processData || "string" == typeof v2.data) && (f2 += (At.test(f2) ? "&" : "?") + v2.data, delete v2.data), false === v2.cache && (f2 = f2.replace(It, "$1"), o2 = (At.test(f2) ? "&" : "?") + "_=" + jt.guid++ + o2), v2.url = f2 + o2), v2.ifModified && (ce.lastModified[f2] && T2.setRequestHeader("If-Modified-Since", ce.lastModified[f2]), ce.etag[f2] && T2.setRequestHeader("If-None-Match", ce.etag[f2])), (v2.data && v2.hasContent && false !== v2.contentType || t2.contentType) && T2.setRequestHeader("Content-Type", v2.contentType), T2.setRequestHeader("Accept", v2.dataTypes[0] && v2.accepts[v2.dataTypes[0]] ? v2.accepts[v2.dataTypes[0]] + ("*" !== v2.dataTypes[0] ? ", " + zt + "; q=0.01" : "") : v2.accepts["*"]), v2.headers) T2.setRequestHeader(i2, v2.headers[i2]);
        if (v2.beforeSend && (false === v2.beforeSend.call(y2, T2, v2) || h2)) return T2.abort();
        if (u2 = "abort", b2.add(v2.complete), T2.done(v2.success), T2.fail(v2.error), c2 = Vt(_t, v2, t2, T2)) {
          if (T2.readyState = 1, g2 && m2.trigger("ajaxSend", [T2, v2]), h2) return T2;
          v2.async && 0 < v2.timeout && (d2 = ie.setTimeout(function() {
            T2.abort("timeout");
          }, v2.timeout));
          try {
            h2 = false, c2.send(a2, l2);
          } catch (e3) {
            if (h2) throw e3;
            l2(-1, e3);
          }
        } else l2(-1, "No Transport");
        function l2(e3, t3, n3, r3) {
          var i3, o3, a3, s3, u3, l3 = t3;
          h2 || (h2 = true, d2 && ie.clearTimeout(d2), c2 = void 0, p2 = r3 || "", T2.readyState = 0 < e3 ? 4 : 0, i3 = 200 <= e3 && e3 < 300 || 304 === e3, n3 && (s3 = (function(e4, t4, n4) {
            var r4, i4, o4, a4, s4 = e4.contents, u4 = e4.dataTypes;
            while ("*" === u4[0]) u4.shift(), void 0 === r4 && (r4 = e4.mimeType || t4.getResponseHeader("Content-Type"));
            if (r4) {
              for (i4 in s4) if (s4[i4] && s4[i4].test(r4)) {
                u4.unshift(i4);
                break;
              }
            }
            if (u4[0] in n4) o4 = u4[0];
            else {
              for (i4 in n4) {
                if (!u4[0] || e4.converters[i4 + " " + u4[0]]) {
                  o4 = i4;
                  break;
                }
                a4 || (a4 = i4);
              }
              o4 = o4 || a4;
            }
            if (o4) return o4 !== u4[0] && u4.unshift(o4), n4[o4];
          })(v2, T2, n3)), !i3 && -1 < ce.inArray("script", v2.dataTypes) && ce.inArray("json", v2.dataTypes) < 0 && (v2.converters["text script"] = function() {
          }), s3 = (function(e4, t4, n4, r4) {
            var i4, o4, a4, s4, u4, l4 = {}, c3 = e4.dataTypes.slice();
            if (c3[1]) for (a4 in e4.converters) l4[a4.toLowerCase()] = e4.converters[a4];
            o4 = c3.shift();
            while (o4) if (e4.responseFields[o4] && (n4[e4.responseFields[o4]] = t4), !u4 && r4 && e4.dataFilter && (t4 = e4.dataFilter(t4, e4.dataType)), u4 = o4, o4 = c3.shift()) {
              if ("*" === o4) o4 = u4;
              else if ("*" !== u4 && u4 !== o4) {
                if (!(a4 = l4[u4 + " " + o4] || l4["* " + o4])) {
                  for (i4 in l4) if ((s4 = i4.split(" "))[1] === o4 && (a4 = l4[u4 + " " + s4[0]] || l4["* " + s4[0]])) {
                    true === a4 ? a4 = l4[i4] : true !== l4[i4] && (o4 = s4[0], c3.unshift(s4[1]));
                    break;
                  }
                }
                if (true !== a4) if (a4 && e4["throws"]) t4 = a4(t4);
                else try {
                  t4 = a4(t4);
                } catch (e5) {
                  return { state: "parsererror", error: a4 ? e5 : "No conversion from " + u4 + " to " + o4 };
                }
              }
            }
            return { state: "success", data: t4 };
          })(v2, s3, T2, i3), i3 ? (v2.ifModified && ((u3 = T2.getResponseHeader("Last-Modified")) && (ce.lastModified[f2] = u3), (u3 = T2.getResponseHeader("etag")) && (ce.etag[f2] = u3)), 204 === e3 || "HEAD" === v2.type ? l3 = "nocontent" : 304 === e3 ? l3 = "notmodified" : (l3 = s3.state, o3 = s3.data, i3 = !(a3 = s3.error))) : (a3 = l3, !e3 && l3 || (l3 = "error", e3 < 0 && (e3 = 0))), T2.status = e3, T2.statusText = (t3 || l3) + "", i3 ? x2.resolveWith(y2, [o3, l3, T2]) : x2.rejectWith(y2, [T2, l3, a3]), T2.statusCode(w2), w2 = void 0, g2 && m2.trigger(i3 ? "ajaxSuccess" : "ajaxError", [T2, v2, i3 ? o3 : a3]), b2.fireWith(y2, [T2, l3]), g2 && (m2.trigger("ajaxComplete", [T2, v2]), --ce.active || ce.event.trigger("ajaxStop")));
        }
        return T2;
      }, getJSON: function(e2, t2, n2) {
        return ce.get(e2, t2, n2, "json");
      }, getScript: function(e2, t2) {
        return ce.get(e2, void 0, t2, "script");
      } }), ce.each(["get", "post"], function(e2, i2) {
        ce[i2] = function(e3, t2, n2, r2) {
          return v(t2) && (r2 = r2 || n2, n2 = t2, t2 = void 0), ce.ajax(ce.extend({ url: e3, type: i2, dataType: r2, data: t2, success: n2 }, ce.isPlainObject(e3) && e3));
        };
      }), ce.ajaxPrefilter(function(e2) {
        var t2;
        for (t2 in e2.headers) "content-type" === t2.toLowerCase() && (e2.contentType = e2.headers[t2] || "");
      }), ce._evalUrl = function(e2, t2, n2) {
        return ce.ajax({ url: e2, type: "GET", dataType: "script", cache: true, async: false, global: false, converters: { "text script": function() {
        } }, dataFilter: function(e3) {
          ce.globalEval(e3, t2, n2);
        } });
      }, ce.fn.extend({ wrapAll: function(e2) {
        var t2;
        return this[0] && (v(e2) && (e2 = e2.call(this[0])), t2 = ce(e2, this[0].ownerDocument).eq(0).clone(true), this[0].parentNode && t2.insertBefore(this[0]), t2.map(function() {
          var e3 = this;
          while (e3.firstElementChild) e3 = e3.firstElementChild;
          return e3;
        }).append(this)), this;
      }, wrapInner: function(n2) {
        return v(n2) ? this.each(function(e2) {
          ce(this).wrapInner(n2.call(this, e2));
        }) : this.each(function() {
          var e2 = ce(this), t2 = e2.contents();
          t2.length ? t2.wrapAll(n2) : e2.append(n2);
        });
      }, wrap: function(t2) {
        var n2 = v(t2);
        return this.each(function(e2) {
          ce(this).wrapAll(n2 ? t2.call(this, e2) : t2);
        });
      }, unwrap: function(e2) {
        return this.parent(e2).not("body").each(function() {
          ce(this).replaceWith(this.childNodes);
        }), this;
      } }), ce.expr.pseudos.hidden = function(e2) {
        return !ce.expr.pseudos.visible(e2);
      }, ce.expr.pseudos.visible = function(e2) {
        return !!(e2.offsetWidth || e2.offsetHeight || e2.getClientRects().length);
      }, ce.ajaxSettings.xhr = function() {
        try {
          return new ie.XMLHttpRequest();
        } catch (e2) {
        }
      };
      var Yt = { 0: 200, 1223: 204 }, Qt = ce.ajaxSettings.xhr();
      le.cors = !!Qt && "withCredentials" in Qt, le.ajax = Qt = !!Qt, ce.ajaxTransport(function(i2) {
        var o2, a2;
        if (le.cors || Qt && !i2.crossDomain) return { send: function(e2, t2) {
          var n2, r2 = i2.xhr();
          if (r2.open(i2.type, i2.url, i2.async, i2.username, i2.password), i2.xhrFields) for (n2 in i2.xhrFields) r2[n2] = i2.xhrFields[n2];
          for (n2 in i2.mimeType && r2.overrideMimeType && r2.overrideMimeType(i2.mimeType), i2.crossDomain || e2["X-Requested-With"] || (e2["X-Requested-With"] = "XMLHttpRequest"), e2) r2.setRequestHeader(n2, e2[n2]);
          o2 = function(e3) {
            return function() {
              o2 && (o2 = a2 = r2.onload = r2.onerror = r2.onabort = r2.ontimeout = r2.onreadystatechange = null, "abort" === e3 ? r2.abort() : "error" === e3 ? "number" != typeof r2.status ? t2(0, "error") : t2(r2.status, r2.statusText) : t2(Yt[r2.status] || r2.status, r2.statusText, "text" !== (r2.responseType || "text") || "string" != typeof r2.responseText ? { binary: r2.response } : { text: r2.responseText }, r2.getAllResponseHeaders()));
            };
          }, r2.onload = o2(), a2 = r2.onerror = r2.ontimeout = o2("error"), void 0 !== r2.onabort ? r2.onabort = a2 : r2.onreadystatechange = function() {
            4 === r2.readyState && ie.setTimeout(function() {
              o2 && a2();
            });
          }, o2 = o2("abort");
          try {
            r2.send(i2.hasContent && i2.data || null);
          } catch (e3) {
            if (o2) throw e3;
          }
        }, abort: function() {
          o2 && o2();
        } };
      }), ce.ajaxPrefilter(function(e2) {
        e2.crossDomain && (e2.contents.script = false);
      }), ce.ajaxSetup({ accepts: { script: "text/javascript, application/javascript, application/ecmascript, application/x-ecmascript" }, contents: { script: /\b(?:java|ecma)script\b/ }, converters: { "text script": function(e2) {
        return ce.globalEval(e2), e2;
      } } }), ce.ajaxPrefilter("script", function(e2) {
        void 0 === e2.cache && (e2.cache = false), e2.crossDomain && (e2.type = "GET");
      }), ce.ajaxTransport("script", function(n2) {
        var r2, i2;
        if (n2.crossDomain || n2.scriptAttrs) return { send: function(e2, t2) {
          r2 = ce("<script>").attr(n2.scriptAttrs || {}).prop({ charset: n2.scriptCharset, src: n2.url }).on("load error", i2 = function(e3) {
            r2.remove(), i2 = null, e3 && t2("error" === e3.type ? 404 : 200, e3.type);
          }), C.head.appendChild(r2[0]);
        }, abort: function() {
          i2 && i2();
        } };
      });
      var Jt, Kt = [], Zt = /(=)\?(?=&|$)|\?\?/;
      ce.ajaxSetup({ jsonp: "callback", jsonpCallback: function() {
        var e2 = Kt.pop() || ce.expando + "_" + jt.guid++;
        return this[e2] = true, e2;
      } }), ce.ajaxPrefilter("json jsonp", function(e2, t2, n2) {
        var r2, i2, o2, a2 = false !== e2.jsonp && (Zt.test(e2.url) ? "url" : "string" == typeof e2.data && 0 === (e2.contentType || "").indexOf("application/x-www-form-urlencoded") && Zt.test(e2.data) && "data");
        if (a2 || "jsonp" === e2.dataTypes[0]) return r2 = e2.jsonpCallback = v(e2.jsonpCallback) ? e2.jsonpCallback() : e2.jsonpCallback, a2 ? e2[a2] = e2[a2].replace(Zt, "$1" + r2) : false !== e2.jsonp && (e2.url += (At.test(e2.url) ? "&" : "?") + e2.jsonp + "=" + r2), e2.converters["script json"] = function() {
          return o2 || ce.error(r2 + " was not called"), o2[0];
        }, e2.dataTypes[0] = "json", i2 = ie[r2], ie[r2] = function() {
          o2 = arguments;
        }, n2.always(function() {
          void 0 === i2 ? ce(ie).removeProp(r2) : ie[r2] = i2, e2[r2] && (e2.jsonpCallback = t2.jsonpCallback, Kt.push(r2)), o2 && v(i2) && i2(o2[0]), o2 = i2 = void 0;
        }), "script";
      }), le.createHTMLDocument = ((Jt = C.implementation.createHTMLDocument("").body).innerHTML = "<form></form><form></form>", 2 === Jt.childNodes.length), ce.parseHTML = function(e2, t2, n2) {
        return "string" != typeof e2 ? [] : ("boolean" == typeof t2 && (n2 = t2, t2 = false), t2 || (le.createHTMLDocument ? ((r2 = (t2 = C.implementation.createHTMLDocument("")).createElement("base")).href = C.location.href, t2.head.appendChild(r2)) : t2 = C), o2 = !n2 && [], (i2 = w.exec(e2)) ? [t2.createElement(i2[1])] : (i2 = Ae([e2], t2, o2), o2 && o2.length && ce(o2).remove(), ce.merge([], i2.childNodes)));
        var r2, i2, o2;
      }, ce.fn.load = function(e2, t2, n2) {
        var r2, i2, o2, a2 = this, s2 = e2.indexOf(" ");
        return -1 < s2 && (r2 = Tt(e2.slice(s2)), e2 = e2.slice(0, s2)), v(t2) ? (n2 = t2, t2 = void 0) : t2 && "object" == typeof t2 && (i2 = "POST"), 0 < a2.length && ce.ajax({ url: e2, type: i2 || "GET", dataType: "html", data: t2 }).done(function(e3) {
          o2 = arguments, a2.html(r2 ? ce("<div>").append(ce.parseHTML(e3)).find(r2) : e3);
        }).always(n2 && function(e3, t3) {
          a2.each(function() {
            n2.apply(this, o2 || [e3.responseText, t3, e3]);
          });
        }), this;
      }, ce.expr.pseudos.animated = function(t2) {
        return ce.grep(ce.timers, function(e2) {
          return t2 === e2.elem;
        }).length;
      }, ce.offset = { setOffset: function(e2, t2, n2) {
        var r2, i2, o2, a2, s2, u2, l2 = ce.css(e2, "position"), c2 = ce(e2), f2 = {};
        "static" === l2 && (e2.style.position = "relative"), s2 = c2.offset(), o2 = ce.css(e2, "top"), u2 = ce.css(e2, "left"), ("absolute" === l2 || "fixed" === l2) && -1 < (o2 + u2).indexOf("auto") ? (a2 = (r2 = c2.position()).top, i2 = r2.left) : (a2 = parseFloat(o2) || 0, i2 = parseFloat(u2) || 0), v(t2) && (t2 = t2.call(e2, n2, ce.extend({}, s2))), null != t2.top && (f2.top = t2.top - s2.top + a2), null != t2.left && (f2.left = t2.left - s2.left + i2), "using" in t2 ? t2.using.call(e2, f2) : c2.css(f2);
      } }, ce.fn.extend({ offset: function(t2) {
        if (arguments.length) return void 0 === t2 ? this : this.each(function(e3) {
          ce.offset.setOffset(this, t2, e3);
        });
        var e2, n2, r2 = this[0];
        return r2 ? r2.getClientRects().length ? (e2 = r2.getBoundingClientRect(), n2 = r2.ownerDocument.defaultView, { top: e2.top + n2.pageYOffset, left: e2.left + n2.pageXOffset }) : { top: 0, left: 0 } : void 0;
      }, position: function() {
        if (this[0]) {
          var e2, t2, n2, r2 = this[0], i2 = { top: 0, left: 0 };
          if ("fixed" === ce.css(r2, "position")) t2 = r2.getBoundingClientRect();
          else {
            t2 = this.offset(), n2 = r2.ownerDocument, e2 = r2.offsetParent || n2.documentElement;
            while (e2 && (e2 === n2.body || e2 === n2.documentElement) && "static" === ce.css(e2, "position")) e2 = e2.parentNode;
            e2 && e2 !== r2 && 1 === e2.nodeType && ((i2 = ce(e2).offset()).top += ce.css(e2, "borderTopWidth", true), i2.left += ce.css(e2, "borderLeftWidth", true));
          }
          return { top: t2.top - i2.top - ce.css(r2, "marginTop", true), left: t2.left - i2.left - ce.css(r2, "marginLeft", true) };
        }
      }, offsetParent: function() {
        return this.map(function() {
          var e2 = this.offsetParent;
          while (e2 && "static" === ce.css(e2, "position")) e2 = e2.offsetParent;
          return e2 || J;
        });
      } }), ce.each({ scrollLeft: "pageXOffset", scrollTop: "pageYOffset" }, function(t2, i2) {
        var o2 = "pageYOffset" === i2;
        ce.fn[t2] = function(e2) {
          return M(this, function(e3, t3, n2) {
            var r2;
            if (y(e3) ? r2 = e3 : 9 === e3.nodeType && (r2 = e3.defaultView), void 0 === n2) return r2 ? r2[i2] : e3[t3];
            r2 ? r2.scrollTo(o2 ? r2.pageXOffset : n2, o2 ? n2 : r2.pageYOffset) : e3[t3] = n2;
          }, t2, e2, arguments.length);
        };
      }), ce.each(["top", "left"], function(e2, n2) {
        ce.cssHooks[n2] = Ye(le.pixelPosition, function(e3, t2) {
          if (t2) return t2 = Ge(e3, n2), _e.test(t2) ? ce(e3).position()[n2] + "px" : t2;
        });
      }), ce.each({ Height: "height", Width: "width" }, function(a2, s2) {
        ce.each({ padding: "inner" + a2, content: s2, "": "outer" + a2 }, function(r2, o2) {
          ce.fn[o2] = function(e2, t2) {
            var n2 = arguments.length && (r2 || "boolean" != typeof e2), i2 = r2 || (true === e2 || true === t2 ? "margin" : "border");
            return M(this, function(e3, t3, n3) {
              var r3;
              return y(e3) ? 0 === o2.indexOf("outer") ? e3["inner" + a2] : e3.document.documentElement["client" + a2] : 9 === e3.nodeType ? (r3 = e3.documentElement, Math.max(e3.body["scroll" + a2], r3["scroll" + a2], e3.body["offset" + a2], r3["offset" + a2], r3["client" + a2])) : void 0 === n3 ? ce.css(e3, t3, i2) : ce.style(e3, t3, n3, i2);
            }, s2, n2 ? e2 : void 0, n2);
          };
        });
      }), ce.each(["ajaxStart", "ajaxStop", "ajaxComplete", "ajaxError", "ajaxSuccess", "ajaxSend"], function(e2, t2) {
        ce.fn[t2] = function(e3) {
          return this.on(t2, e3);
        };
      }), ce.fn.extend({ bind: function(e2, t2, n2) {
        return this.on(e2, null, t2, n2);
      }, unbind: function(e2, t2) {
        return this.off(e2, null, t2);
      }, delegate: function(e2, t2, n2, r2) {
        return this.on(t2, e2, n2, r2);
      }, undelegate: function(e2, t2, n2) {
        return 1 === arguments.length ? this.off(e2, "**") : this.off(t2, e2 || "**", n2);
      }, hover: function(e2, t2) {
        return this.on("mouseenter", e2).on("mouseleave", t2 || e2);
      } }), ce.each("blur focus focusin focusout resize scroll click dblclick mousedown mouseup mousemove mouseover mouseout mouseenter mouseleave change select submit keydown keypress keyup contextmenu".split(" "), function(e2, n2) {
        ce.fn[n2] = function(e3, t2) {
          return 0 < arguments.length ? this.on(n2, null, e3, t2) : this.trigger(n2);
        };
      });
      var en = /^[\s\uFEFF\xA0]+|([^\s\uFEFF\xA0])[\s\uFEFF\xA0]+$/g;
      ce.proxy = function(e2, t2) {
        var n2, r2, i2;
        if ("string" == typeof t2 && (n2 = e2[t2], t2 = e2, e2 = n2), v(e2)) return r2 = ae.call(arguments, 2), (i2 = function() {
          return e2.apply(t2 || this, r2.concat(ae.call(arguments)));
        }).guid = e2.guid = e2.guid || ce.guid++, i2;
      }, ce.holdReady = function(e2) {
        e2 ? ce.readyWait++ : ce.ready(true);
      }, ce.isArray = Array.isArray, ce.parseJSON = JSON.parse, ce.nodeName = fe, ce.isFunction = v, ce.isWindow = y, ce.camelCase = F, ce.type = x, ce.now = Date.now, ce.isNumeric = function(e2) {
        var t2 = ce.type(e2);
        return ("number" === t2 || "string" === t2) && !isNaN(e2 - parseFloat(e2));
      }, ce.trim = function(e2) {
        return null == e2 ? "" : (e2 + "").replace(en, "$1");
      }, "function" == typeof define && define.amd && define("jquery", [], function() {
        return ce;
      });
      var tn = ie.jQuery, nn = ie.$;
      return ce.noConflict = function(e2) {
        return ie.$ === ce && (ie.$ = nn), e2 && ie.jQuery === ce && (ie.jQuery = tn), ce;
      }, "undefined" == typeof e && (ie.jQuery = ie.$ = ce), ce;
    });
  }
});

// src/ui/sandbox-shim.ts
var sandbox_shim_exports = {};
__export(sandbox_shim_exports, {
  buildHelperScriptsStageHtml: () => buildHelperScriptsStageHtml,
  buildProseBeautifierSrcDoc: () => buildProseBeautifierSrcDoc,
  buildSandboxedSrcDoc: () => buildSandboxedSrcDoc,
  ensureHostJQuery: () => ensureHostJQuery,
  installPanelBridge: () => installPanelBridge,
  isProseBeautifierScript: () => isProseBeautifierScript,
  normalizeSandboxMessageOps: () => normalizeSandboxMessageOps,
  parseSlashCommandAction: () => parseSlashCommandAction,
  parseSlashCommandToMessage: () => parseSlashCommandToMessage,
  proseTextToStMesHtml: () => proseTextToStMesHtml,
  reloadSandboxDefaults: () => reloadSandboxDefaults,
  replyToHelperControl: () => replyToHelperControl,
  safeJsonForInlineScript: () => safeJsonForInlineScript,
  sanitizeHelperScriptForInlineStage: () => sanitizeHelperScriptForInlineStage
});
module.exports = __toCommonJS(sandbox_shim_exports);

// node_modules/strip-literal/dist/index.mjs
var import_js_tokens = __toESM(require_js_tokens(), 1);
var FILL_COMMENT = " ";
function stripLiteralFromToken(token, fillChar, filter) {
  if (token.type === "SingleLineComment") {
    return FILL_COMMENT.repeat(token.value.length);
  }
  if (token.type === "MultiLineComment") {
    return token.value.replace(/[^\n]/g, FILL_COMMENT);
  }
  if (token.type === "StringLiteral") {
    if (!token.closed) {
      return token.value;
    }
    const body = token.value.slice(1, -1);
    if (filter(body)) {
      return token.value[0] + fillChar.repeat(body.length) + token.value[token.value.length - 1];
    }
  }
  if (token.type === "NoSubstitutionTemplate") {
    const body = token.value.slice(1, -1);
    if (filter(body)) {
      return `\`${body.replace(/[^\n]/g, fillChar)}\``;
    }
  }
  if (token.type === "RegularExpressionLiteral") {
    const body = token.value;
    if (filter(body)) {
      return body.replace(/\/(.*)\/(\w?)$/g, (_, $1, $2) => `/${fillChar.repeat($1.length)}/${$2}`);
    }
  }
  if (token.type === "TemplateHead") {
    const body = token.value.slice(1, -2);
    if (filter(body)) {
      return `\`${body.replace(/[^\n]/g, fillChar)}\${`;
    }
  }
  if (token.type === "TemplateTail") {
    const body = token.value.slice(0, -2);
    if (filter(body)) {
      return `}${body.replace(/[^\n]/g, fillChar)}\``;
    }
  }
  if (token.type === "TemplateMiddle") {
    const body = token.value.slice(1, -2);
    if (filter(body)) {
      return `}${body.replace(/[^\n]/g, fillChar)}\${`;
    }
  }
  return token.value;
}
function optionsWithDefaults(options) {
  return {
    fillChar: options?.fillChar ?? " ",
    filter: options?.filter ?? (() => true)
  };
}
function stripLiteral(code, options) {
  let result = "";
  const _options = optionsWithDefaults(options);
  for (const token of (0, import_js_tokens.default)(code, { jsx: false })) {
    result += stripLiteralFromToken(token, _options.fillChar, _options.filter);
  }
  return result;
}

// src/ui/sandbox-shim.ts
var import_jquery_min = __toESM(require_jquery_min(), 1);

// node_modules/jquery/LICENSE.txt?raw
var LICENSE_default = 'Copyright OpenJS Foundation and other contributors, https://openjsf.org/\n\nPermission is hereby granted, free of charge, to any person obtaining\na copy of this software and associated documentation files (the\n"Software"), to deal in the Software without restriction, including\nwithout limitation the rights to use, copy, modify, merge, publish,\ndistribute, sublicense, and/or sell copies of the Software, and to\npermit persons to whom the Software is furnished to do so, subject to\nthe following conditions:\n\nThe above copyright notice and this permission notice shall be\nincluded in all copies or substantial portions of the Software.\n\nTHE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,\nEXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF\nMERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND\nNONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE\nLIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION\nOF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION\nWITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.\n';

// node_modules/js-yaml/dist/js-yaml.mjs
var NOT_RESOLVED = Symbol("NOT_RESOLVED");
function defineScalarTag(tagName, options) {
  return {
    tagName,
    nodeKind: "scalar",
    implicit: options.implicit ?? false,
    matchByTagPrefix: options.matchByTagPrefix ?? false,
    implicitFirstChars: options.implicitFirstChars ?? null,
    resolve: options.resolve,
    identify: options.identify,
    represent: options.represent ?? ((data) => String(data)),
    representTagName: options.representTagName ?? (() => tagName)
  };
}
function defineSequenceTag(tagName, options) {
  const carrierIsResult = options.finalize === void 0;
  return {
    tagName,
    nodeKind: "sequence",
    implicit: false,
    matchByTagPrefix: options.matchByTagPrefix ?? false,
    create: options.create,
    addItem: options.addItem,
    finalize: options.finalize ?? ((carrier) => carrier),
    carrierIsResult,
    identify: options.identify,
    represent: options.represent ?? ((data) => data),
    representTagName: options.representTagName ?? (() => tagName)
  };
}
function defineMappingTag(tagName, options) {
  const carrierIsResult = options.finalize === void 0;
  return {
    tagName,
    nodeKind: "mapping",
    implicit: false,
    matchByTagPrefix: options.matchByTagPrefix ?? false,
    create: options.create,
    addPair: options.addPair,
    has: options.has,
    keys: options.keys,
    get: options.get,
    finalize: options.finalize ?? ((carrier) => carrier),
    carrierIsResult,
    identify: options.identify,
    represent: options.represent ?? ((data) => data),
    representTagName: options.representTagName ?? (() => tagName)
  };
}
var strTag = defineScalarTag("tag:yaml.org,2002:str", {
  resolve: (source) => source,
  identify: (data) => typeof data === "string"
});
var NULL_VALUES$1 = [
  "",
  "~",
  "null",
  "Null",
  "NULL"
];
var nullCoreTag = defineScalarTag("tag:yaml.org,2002:null", {
  implicit: true,
  implicitFirstChars: [
    "",
    "~",
    "n",
    "N"
  ],
  resolve: (source) => {
    if (NULL_VALUES$1.indexOf(source) !== -1) return null;
    return NOT_RESOLVED;
  },
  identify: (object) => object === null,
  represent: () => "null"
});
var nullJsonTag = defineScalarTag("tag:yaml.org,2002:null", {
  implicit: true,
  implicitFirstChars: ["n"],
  resolve: (source, isExplicit) => {
    if (source === "null" || isExplicit && source === "") return null;
    return NOT_RESOLVED;
  },
  identify: (object) => object === null,
  represent: () => "null"
});
var NULL_VALUES = [
  "",
  "~",
  "null",
  "Null",
  "NULL"
];
var nullYaml11Tag = defineScalarTag("tag:yaml.org,2002:null", {
  implicit: true,
  implicitFirstChars: [
    "",
    "~",
    "n",
    "N"
  ],
  resolve: (source) => {
    if (NULL_VALUES.indexOf(source) !== -1) return null;
    return NOT_RESOLVED;
  },
  identify: (object) => object === null,
  represent: () => "null"
});
var TRUE_VALUES$2 = [
  "true",
  "True",
  "TRUE"
];
var FALSE_VALUES$2 = [
  "false",
  "False",
  "FALSE"
];
var boolCoreTag = defineScalarTag("tag:yaml.org,2002:bool", {
  implicit: true,
  implicitFirstChars: [
    "t",
    "T",
    "f",
    "F"
  ],
  resolve: (source) => {
    if (TRUE_VALUES$2.indexOf(source) !== -1) return true;
    if (FALSE_VALUES$2.indexOf(source) !== -1) return false;
    return NOT_RESOLVED;
  },
  identify: (object) => Object.prototype.toString.call(object) === "[object Boolean]",
  represent: (object) => object ? "true" : "false"
});
var TRUE_VALUES$1 = ["true"];
var FALSE_VALUES$1 = ["false"];
var boolJsonTag = defineScalarTag("tag:yaml.org,2002:bool", {
  implicit: true,
  implicitFirstChars: ["t", "f"],
  resolve: (source) => {
    if (TRUE_VALUES$1.indexOf(source) !== -1) return true;
    if (FALSE_VALUES$1.indexOf(source) !== -1) return false;
    return NOT_RESOLVED;
  },
  identify: (object) => Object.prototype.toString.call(object) === "[object Boolean]",
  represent: (object) => object ? "true" : "false"
});
var TRUE_VALUES = [
  "true",
  "True",
  "TRUE",
  "y",
  "Y",
  "yes",
  "Yes",
  "YES",
  "on",
  "On",
  "ON"
];
var FALSE_VALUES = [
  "false",
  "False",
  "FALSE",
  "n",
  "N",
  "no",
  "No",
  "NO",
  "off",
  "Off",
  "OFF"
];
var boolYaml11Tag = defineScalarTag("tag:yaml.org,2002:bool", {
  implicit: true,
  implicitFirstChars: [
    "y",
    "Y",
    "n",
    "N",
    "t",
    "T",
    "f",
    "F",
    "o",
    "O"
  ],
  resolve: (source) => {
    if (TRUE_VALUES.indexOf(source) !== -1) return true;
    if (FALSE_VALUES.indexOf(source) !== -1) return false;
    return NOT_RESOLVED;
  },
  identify: (object) => Object.prototype.toString.call(object) === "[object Boolean]",
  represent: (object) => object ? "true" : "false"
});
var YAML_INTEGER_IMPLICIT_PATTERN$1 = /* @__PURE__ */ new RegExp("^(?:0o[0-7]+|0x[0-9a-fA-F]+|[-+]?[0-9]+)$");
var YAML_INTEGER_EXPLICIT_PATTERN$1 = /* @__PURE__ */ new RegExp("^(?:[-+]?0b[0-1]+|[-+]?0o[0-7]+|[-+]?0x[0-9a-fA-F]+|[-+]?[0-9]+)$");
function parseYamlInteger$2(source) {
  let value = source;
  let sign = 1;
  if (value[0] === "-" || value[0] === "+") {
    if (value[0] === "-") sign = -1;
    value = value.slice(1);
  }
  if (value.startsWith("0b")) return sign * parseInt(value.slice(2), 2);
  if (value.startsWith("0o")) return sign * parseInt(value.slice(2), 8);
  if (value.startsWith("0x")) return sign * parseInt(value.slice(2), 16);
  return sign * parseInt(value, 10);
}
function resolveYamlInteger$2(source, isExplicit) {
  if (isExplicit) {
    if (!YAML_INTEGER_EXPLICIT_PATTERN$1.test(source)) return NOT_RESOLVED;
  } else if (!YAML_INTEGER_IMPLICIT_PATTERN$1.test(source)) return NOT_RESOLVED;
  const result = parseYamlInteger$2(source);
  return Number.isFinite(result) ? result : NOT_RESOLVED;
}
var intCoreTag = defineScalarTag("tag:yaml.org,2002:int", {
  implicit: true,
  implicitFirstChars: [
    "-",
    "+",
    ..."0123456789"
  ],
  resolve: resolveYamlInteger$2,
  identify: (object) => Number.isInteger(object) && !Object.is(object, -0) && object.toString(10).indexOf("e") < 0,
  represent: (object) => object.toString(10)
});
var YAML_INTEGER_IMPLICIT_PATTERN = /* @__PURE__ */ new RegExp("^-?(?:0|[1-9][0-9]*)$");
var YAML_INTEGER_EXPLICIT_PATTERN = /* @__PURE__ */ new RegExp("^(?:[-+]?0b[0-1]+|[-+]?0o[0-7]+|[-+]?0x[0-9a-fA-F]+|[-+]?[0-9]+)$");
function parseYamlInteger$1(source) {
  let value = source;
  let sign = 1;
  if (value[0] === "-" || value[0] === "+") {
    if (value[0] === "-") sign = -1;
    value = value.slice(1);
  }
  if (value.startsWith("0b")) return sign * parseInt(value.slice(2), 2);
  if (value.startsWith("0o")) return sign * parseInt(value.slice(2), 8);
  if (value.startsWith("0x")) return sign * parseInt(value.slice(2), 16);
  return sign * parseInt(value, 10);
}
function resolveYamlInteger$1(source, isExplicit) {
  if (isExplicit) {
    if (!YAML_INTEGER_EXPLICIT_PATTERN.test(source)) return NOT_RESOLVED;
  } else if (!YAML_INTEGER_IMPLICIT_PATTERN.test(source)) return NOT_RESOLVED;
  const result = parseYamlInteger$1(source);
  return Number.isFinite(result) ? result : NOT_RESOLVED;
}
var intJsonTag = defineScalarTag("tag:yaml.org,2002:int", {
  implicit: true,
  implicitFirstChars: ["-", ..."0123456789"],
  resolve: resolveYamlInteger$1,
  identify: (object) => Number.isInteger(object) && !Object.is(object, -0) && object.toString(10).indexOf("e") < 0,
  represent: (object) => object.toString(10)
});
var YAML_INTEGER_PATTERN = /* @__PURE__ */ new RegExp("^(?:[-+]?0b[0-1_]+|[-+]?0[0-7_]+|[-+]?0x[0-9a-fA-F_]+|[-+]?[0-9][0-9_]*(?::[0-5]?[0-9])+|[-+]?(?:0|[1-9][0-9_]*))$");
function parseYamlInteger(source) {
  let value = source.replace(/_/g, "");
  let sign = 1;
  if (value[0] === "-" || value[0] === "+") {
    if (value[0] === "-") sign = -1;
    value = value.slice(1);
  }
  if (value.startsWith("0b")) return sign * parseInt(value.slice(2), 2);
  if (value.startsWith("0x")) return sign * parseInt(value.slice(2), 16);
  if (value.includes(":")) {
    let result = 0;
    for (const part of value.split(":")) result = result * 60 + Number(part);
    return sign * result;
  }
  if (value !== "0" && value[0] === "0") return sign * parseInt(value, 8);
  return sign * parseInt(value, 10);
}
function resolveYamlInteger(source) {
  if (!YAML_INTEGER_PATTERN.test(source)) return NOT_RESOLVED;
  const result = parseYamlInteger(source);
  return Number.isFinite(result) ? result : NOT_RESOLVED;
}
var intYaml11Tag = defineScalarTag("tag:yaml.org,2002:int", {
  implicit: true,
  implicitFirstChars: [
    "-",
    "+",
    ..."0123456789"
  ],
  resolve: resolveYamlInteger,
  identify: (object) => Number.isInteger(object) && !Object.is(object, -0) && object.toString(10).indexOf("e") < 0,
  represent: (object) => object.toString(10)
});
var YAML_FLOAT_PATTERN$1 = /* @__PURE__ */ new RegExp("^(?:[-+]?[0-9]+(?:\\.[0-9]*)?(?:[eE][-+]?[0-9]+)?|[-+]?\\.[0-9]+(?:[eE][-+]?[0-9]+)?|[-+]?\\.(?:inf|Inf|INF)|\\.(?:nan|NaN|NAN))$");
var YAML_FLOAT_SPECIAL_PATTERN$1 = /* @__PURE__ */ new RegExp("^(?:[-+]?\\.(?:inf|Inf|INF)|\\.(?:nan|NaN|NAN))$");
function resolveYamlFloat$2(source) {
  if (!YAML_FLOAT_PATTERN$1.test(source)) return NOT_RESOLVED;
  let value = source.toLowerCase();
  const sign = value[0] === "-" ? -1 : 1;
  if ("+-".includes(value[0])) value = value.slice(1);
  if (value === ".inf") return sign === 1 ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY;
  if (value === ".nan") return NaN;
  const result = sign * parseFloat(value);
  if (Number.isFinite(result) || YAML_FLOAT_SPECIAL_PATTERN$1.test(source)) return result;
  return NOT_RESOLVED;
}
function representYamlFloat$2(object) {
  if (isNaN(object)) return ".nan";
  if (object === Number.POSITIVE_INFINITY) return ".inf";
  if (object === Number.NEGATIVE_INFINITY) return "-.inf";
  if (Object.is(object, -0)) return "-0.0";
  const result = object.toString(10);
  return /^[-+]?[0-9]+e/.test(result) ? result.replace("e", ".e") : result;
}
var floatCoreTag = defineScalarTag("tag:yaml.org,2002:float", {
  implicit: true,
  implicitFirstChars: [
    "-",
    "+",
    ".",
    ..."0123456789"
  ],
  resolve: resolveYamlFloat$2,
  identify: (object) => typeof object === "number" && (!Number.isInteger(object) || Object.is(object, -0) || object.toString(10).indexOf("e") >= 0),
  represent: representYamlFloat$2
});
var YAML_FLOAT_IMPLICIT_PATTERN = /* @__PURE__ */ new RegExp("^-?(?:0|[1-9][0-9]*)(?:\\.[0-9]*)?(?:[eE][-+]?[0-9]+)?$");
var YAML_FLOAT_EXPLICIT_PATTERN = /* @__PURE__ */ new RegExp("^(?:[-+]?[0-9]+(?:\\.[0-9]*)?(?:[eE][-+]?[0-9]+)?|[-+]?\\.[0-9]+(?:[eE][-+]?[0-9]+)?|[-+]?\\.(?:inf|Inf|INF)|\\.(?:nan|NaN|NAN))$");
function resolveYamlFloat$1(source, isExplicit) {
  if (isExplicit) {
    if (!YAML_FLOAT_EXPLICIT_PATTERN.test(source)) return NOT_RESOLVED;
    let value = source.toLowerCase();
    const sign = value[0] === "-" ? -1 : 1;
    if ("+-".includes(value[0])) value = value.slice(1);
    if (value === ".inf") return sign === 1 ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY;
    if (value === ".nan") return NaN;
    const result2 = sign * parseFloat(value);
    return Number.isFinite(result2) ? result2 : NOT_RESOLVED;
  }
  if (!YAML_FLOAT_IMPLICIT_PATTERN.test(source)) return NOT_RESOLVED;
  const result = Number(source);
  if (Number.isFinite(result)) return result;
  return NOT_RESOLVED;
}
function representYamlFloat$1(object) {
  if (isNaN(object)) return ".nan";
  if (object === Number.POSITIVE_INFINITY) return ".inf";
  if (object === Number.NEGATIVE_INFINITY) return "-.inf";
  if (Object.is(object, -0)) return "-0.0";
  const result = object.toString(10);
  return /^[-+]?[0-9]+e/.test(result) ? result.replace("e", ".e") : result;
}
var floatJsonTag = defineScalarTag("tag:yaml.org,2002:float", {
  implicit: true,
  implicitFirstChars: ["-", ..."0123456789"],
  resolve: resolveYamlFloat$1,
  identify: (object) => typeof object === "number" && (!Number.isInteger(object) || Object.is(object, -0) || object.toString(10).indexOf("e") >= 0),
  represent: representYamlFloat$1
});
var YAML_FLOAT_PATTERN = /* @__PURE__ */ new RegExp("^(?:[-+]?(?:(?:[0-9][0-9_]*)?\\.[0-9_]*)(?:[eE][-+][0-9]+)?|[-+]?[0-9][0-9_]*(?::[0-5]?[0-9])+\\.[0-9_]*|[-+]?\\.(?:inf|Inf|INF)|\\.(?:nan|NaN|NAN))$");
var YAML_FLOAT_SPECIAL_PATTERN = /* @__PURE__ */ new RegExp("^(?:[-+]?\\.(?:inf|Inf|INF)|\\.(?:nan|NaN|NAN))$");
function resolveYamlFloat(source) {
  if (!YAML_FLOAT_PATTERN.test(source)) return NOT_RESOLVED;
  let value = source.toLowerCase().replace(/_/g, "");
  const sign = value[0] === "-" ? -1 : 1;
  if ("+-".includes(value[0])) value = value.slice(1);
  if (value === ".inf") return sign === 1 ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY;
  if (value === ".nan") return NaN;
  let result = 0;
  if (value.includes(":")) {
    for (const part of value.split(":")) result = result * 60 + Number(part);
    result *= sign;
  } else result = sign * parseFloat(value);
  if (Number.isFinite(result) || YAML_FLOAT_SPECIAL_PATTERN.test(source)) return result;
  return NOT_RESOLVED;
}
function representYamlFloat(object) {
  if (isNaN(object)) return ".nan";
  if (object === Number.POSITIVE_INFINITY) return ".inf";
  if (object === Number.NEGATIVE_INFINITY) return "-.inf";
  if (Object.is(object, -0)) return "-0.0";
  const result = object.toString(10);
  return /^[-+]?[0-9]+e/.test(result) ? result.replace("e", ".e") : result;
}
var floatYaml11Tag = defineScalarTag("tag:yaml.org,2002:float", {
  implicit: true,
  implicitFirstChars: [
    "-",
    "+",
    ".",
    ..."0123456789"
  ],
  resolve: resolveYamlFloat,
  identify: (object) => typeof object === "number" && (!Number.isInteger(object) || Object.is(object, -0) || object.toString(10).indexOf("e") >= 0),
  represent: representYamlFloat
});
var mergeTag = defineScalarTag("tag:yaml.org,2002:merge", {
  implicit: true,
  implicitFirstChars: ["<"],
  resolve: (source, isExplicit) => {
    if (source === "<<" || isExplicit && source === "") return "<<";
    return NOT_RESOLVED;
  },
  identify: () => false
});
var BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/;
function resolveYamlBinary(source) {
  const input = source.replace(/\s/g, "");
  if (input.length % 4 !== 0 || !BASE64_PATTERN.test(input)) return NOT_RESOLVED;
  const binary = atob(input);
  const result = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) result[index] = binary.charCodeAt(index);
  return result;
}
function representYamlBinary(object) {
  let binary = "";
  for (let index = 0; index < object.length; index++) binary += String.fromCharCode(object[index]);
  return btoa(binary);
}
var binaryTag = defineScalarTag("tag:yaml.org,2002:binary", {
  resolve: resolveYamlBinary,
  identify: (object) => Object.prototype.toString.call(object) === "[object Uint8Array]",
  represent: representYamlBinary
});
var YAML_DATE_REGEXP = /* @__PURE__ */ new RegExp("^([0-9][0-9][0-9][0-9])-([0-9][0-9])-([0-9][0-9])$");
var YAML_TIMESTAMP_REGEXP = /* @__PURE__ */ new RegExp("^([0-9][0-9][0-9][0-9])-([0-9][0-9]?)-([0-9][0-9]?)(?:[Tt]|[ \\t]+)([0-9][0-9]?):([0-9][0-9]):([0-9][0-9])(?:\\.([0-9]*))?(?:[ \\t]*(Z|([-+])([0-9][0-9]?)(?::([0-9][0-9]))?))?$");
function makeUtcDate(year, month, day, hour = 0, minute = 0, second = 0, fraction = 0) {
  const date = new Date(Date.UTC(year, month, day, hour, minute, second, fraction));
  date.setUTCFullYear(year, month, day);
  return date;
}
function resolveYamlTimestamp(source) {
  let match = YAML_DATE_REGEXP.exec(source);
  if (match === null) match = YAML_TIMESTAMP_REGEXP.exec(source);
  if (match === null) return NOT_RESOLVED;
  const year = +match[1];
  const month = +match[2] - 1;
  const day = +match[3];
  if (!match[4]) {
    const date2 = makeUtcDate(year, month, day);
    if (date2.getUTCFullYear() !== year || date2.getUTCMonth() !== month || date2.getUTCDate() !== day) return NOT_RESOLVED;
    return date2;
  }
  const hour = +match[4];
  const minute = +match[5];
  const second = +match[6];
  let fraction = 0;
  if (hour > 23 || minute > 59 || second > 59) return NOT_RESOLVED;
  if (match[7]) {
    let value = match[7].slice(0, 3);
    while (value.length < 3) value += "0";
    fraction = +value;
  }
  const date = makeUtcDate(year, month, day, hour, minute, second, fraction);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month || date.getUTCDate() !== day) return NOT_RESOLVED;
  if (match[9]) {
    const offsetHour = +match[10];
    const offsetMinute = +(match[11] || 0);
    if (offsetHour > 23 || offsetMinute > 59) return NOT_RESOLVED;
    const offset = (offsetHour * 60 + offsetMinute) * 6e4;
    date.setTime(date.getTime() - (match[9] === "-" ? -offset : offset));
  }
  return date;
}
var timestampTag = defineScalarTag("tag:yaml.org,2002:timestamp", {
  implicit: true,
  implicitFirstChars: [..."0123456789"],
  resolve: resolveYamlTimestamp,
  identify: (object) => object instanceof Date,
  represent: (object) => object.toISOString()
});
var seqTag = defineSequenceTag("tag:yaml.org,2002:seq", {
  create: () => [],
  addItem: (container, item) => {
    container.push(item);
  },
  identify: Array.isArray
});
function isPlainObject(data) {
  if (data === null || typeof data !== "object" || Array.isArray(data)) return false;
  const prototype = Object.getPrototypeOf(data);
  return prototype === null || prototype === Object.prototype;
}
function pick(object, keys) {
  const result = {};
  for (const key of keys) if (object[key] !== void 0) result[key] = object[key];
  return result;
}
var omapTag = defineSequenceTag("tag:yaml.org,2002:omap", {
  create: () => ({
    list: [],
    seen: /* @__PURE__ */ new Set()
  }),
  addItem: (carrier, item) => {
    let key;
    if (item instanceof Map) {
      if (item.size !== 1) return "cannot resolve an ordered map item";
      key = item.keys().next().value;
    } else if (isPlainObject(item)) {
      const itemKeys = Object.keys(item);
      if (itemKeys.length !== 1) return "cannot resolve an ordered map item";
      key = itemKeys[0];
    } else return "cannot resolve an ordered map item";
    if (carrier.seen.has(key)) return "duplicate key in ordered map";
    carrier.seen.add(key);
    carrier.list.push(item);
    return "";
  },
  finalize: (carrier) => carrier.list,
  identify: () => false
});
var pairsTag = defineSequenceTag("tag:yaml.org,2002:pairs", {
  create: () => [],
  addItem: (container, item) => {
    if (item instanceof Map) {
      if (item.size !== 1) return "cannot resolve a pairs item";
      container.push(item.entries().next().value);
      return "";
    }
    if (Object.prototype.toString.call(item) !== "[object Object]") return "cannot resolve a pairs item";
    const object = item;
    const keys = Object.keys(object);
    if (keys.length !== 1) return "cannot resolve a pairs item";
    container.push([keys[0], object[keys[0]]]);
    return "";
  },
  identify: () => false
});
var mapTag = defineMappingTag("tag:yaml.org,2002:map", {
  create: () => ({}),
  identify: isPlainObject,
  represent: (o) => {
    const map = /* @__PURE__ */ new Map();
    for (const key of Object.keys(o)) map.set(key, o[key]);
    return map;
  },
  addPair: (container, key, value) => {
    if (key !== null && typeof key === "object") return "object-based map does not support complex keys";
    const normalizedKey = String(key);
    if (normalizedKey === "__proto__") Object.defineProperty(container, normalizedKey, {
      value,
      enumerable: true,
      configurable: true,
      writable: true
    });
    else container[normalizedKey] = value;
    return "";
  },
  has: (container, key) => {
    if (key !== null && typeof key === "object") return false;
    return Object.prototype.hasOwnProperty.call(container, String(key));
  },
  keys: (container) => Object.keys(container),
  get: (container, key) => {
    const normalizedKey = String(key);
    if (!Object.prototype.hasOwnProperty.call(container, normalizedKey)) return null;
    return container[normalizedKey];
  }
});
var setTag = defineMappingTag("tag:yaml.org,2002:set", {
  create: () => /* @__PURE__ */ new Set(),
  identify: (data) => data instanceof Set,
  represent: (data) => {
    const map = /* @__PURE__ */ new Map();
    for (const key of data) map.set(key, null);
    return map;
  },
  addPair: (container, key, value) => {
    if (value !== null) return "cannot resolve a set item";
    container.add(key);
    return "";
  },
  has: (container, key) => container.has(key),
  keys: (container) => container.keys(),
  get: () => null
});
function createTagDefinitionMap() {
  return {
    scalar: /* @__PURE__ */ Object.create(null),
    sequence: /* @__PURE__ */ Object.create(null),
    mapping: /* @__PURE__ */ Object.create(null)
  };
}
function createTagDefinitionListMap() {
  return {
    scalar: [],
    sequence: [],
    mapping: []
  };
}
function compileTags(tags) {
  const result = [];
  for (const tag of tags) {
    let index = result.length;
    for (let previousIndex = 0; previousIndex < result.length; previousIndex++) {
      const previous = result[previousIndex];
      if (previous.nodeKind === tag.nodeKind && previous.tagName === tag.tagName && previous.matchByTagPrefix === tag.matchByTagPrefix) {
        index = previousIndex;
        break;
      }
    }
    result[index] = tag;
  }
  return result;
}
var Schema = class Schema2 {
  tags;
  /** @internal */
  implicitScalarTags;
  /**
  * Dispatch implicit scalar resolvers by `source.charAt(0)`. Each bucket holds
  * the resolvers that may match that key, in schema order; a key absent from
  * the map uses
  * {@link Schema.implicitScalarAnyFirstChar}
  * (resolvers that declared no first-char constraint, so they apply to any
  * first character).
  */
  implicitScalarByFirstChar;
  implicitScalarAnyFirstChar;
  /**
  * The default scalar tag (`!!str`), resolved once so the composer's fallback
  * for unresolved plain scalars avoids a keyed lookup per scalar.
  *
  * @internal
  */
  defaultScalarTag;
  /**
  * The default container tags (`!!seq` / `!!map`), used by the dumper: when a
  * value is identified by its default tag, the tag is implicit and not
  * printed. Undefined if the schema does not define them (then such values
  * can't be dumped).
  *
  * @internal
  */
  defaultSequenceTag;
  /** @internal */
  defaultMappingTag;
  exact;
  prefix;
  constructor(tags) {
    const compiledTags = compileTags(tags);
    const implicitScalarTags = [];
    const exact = createTagDefinitionMap();
    const prefix = createTagDefinitionListMap();
    for (const tag of compiledTags) {
      if (tag.nodeKind === "scalar" && tag.implicit) {
        if (tag.matchByTagPrefix) throw new Error("Implicit scalar tags cannot match by tag prefix");
        implicitScalarTags.push(tag);
      }
      switch (tag.nodeKind) {
        case "scalar":
          if (tag.matchByTagPrefix) prefix.scalar.push(tag);
          else exact.scalar[tag.tagName] = tag;
          break;
        case "sequence":
          if (tag.matchByTagPrefix) prefix.sequence.push(tag);
          else exact.sequence[tag.tagName] = tag;
          break;
        case "mapping":
          if (tag.matchByTagPrefix) prefix.mapping.push(tag);
          else exact.mapping[tag.tagName] = tag;
      }
    }
    const implicitScalarAnyFirstChar = implicitScalarTags.filter((tag) => tag.implicitFirstChars === null);
    const keys = /* @__PURE__ */ new Set();
    for (const tag of implicitScalarTags) if (tag.implicitFirstChars !== null) for (const key of tag.implicitFirstChars) keys.add(key);
    const implicitScalarByFirstChar = /* @__PURE__ */ new Map();
    for (const key of keys) implicitScalarByFirstChar.set(key, implicitScalarTags.filter((tag) => tag.implicitFirstChars === null || tag.implicitFirstChars.indexOf(key) !== -1));
    const defaultScalarTag = exact.scalar["tag:yaml.org,2002:str"];
    if (!defaultScalarTag) throw new Error("schema does not define the default scalar tag (tag:yaml.org,2002:str)");
    this.tags = compiledTags;
    this.implicitScalarTags = implicitScalarTags;
    this.implicitScalarByFirstChar = implicitScalarByFirstChar;
    this.implicitScalarAnyFirstChar = implicitScalarAnyFirstChar;
    this.defaultScalarTag = defaultScalarTag;
    this.defaultSequenceTag = exact.sequence["tag:yaml.org,2002:seq"];
    this.defaultMappingTag = exact.mapping["tag:yaml.org,2002:map"];
    this.exact = exact;
    this.prefix = prefix;
  }
  /** @internal */
  lookupScalarTag(tagName) {
    const exactTag = this.exact.scalar[tagName];
    if (exactTag) return exactTag;
    for (const tag of this.prefix.scalar) if (tagName.startsWith(tag.tagName)) return tag;
  }
  /** @internal */
  lookupSequenceTag(tagName) {
    const exactTag = this.exact.sequence[tagName];
    if (exactTag) return exactTag;
    for (const tag of this.prefix.sequence) if (tagName.startsWith(tag.tagName)) return tag;
  }
  /** @internal */
  lookupMappingTag(tagName) {
    const exactTag = this.exact.mapping[tagName];
    if (exactTag) return exactTag;
    for (const tag of this.prefix.mapping) if (tagName.startsWith(tag.tagName)) return tag;
  }
  /** @internal */
  resolveImplicitScalarTag(source) {
    const candidates = this.implicitScalarByFirstChar.get(source.charAt(0)) ?? this.implicitScalarAnyFirstChar;
    for (const tag2 of candidates) {
      const value = tag2.resolve(source, false, tag2.tagName);
      if (value !== NOT_RESOLVED) return {
        value,
        tag: tag2
      };
    }
    const tag = this.defaultScalarTag;
    return {
      value: tag.resolve(source, false, tag.tagName),
      tag
    };
  }
  /**
  * Creates a new schema with the specified tags added. If a tag already
  * exists, it is replaced by the specified tag.
  *
  * @example
  *
  * ```javascript
  * import { CORE_SCHEMA, mergeTag, realMapTag } from 'js-yaml'
  *
  * const schema = CORE_SCHEMA.withTags(mergeTag, realMapTag)
  * ```
  */
  withTags(...tags) {
    let flatTags = [];
    for (const tag of tags) flatTags = flatTags.concat(tag);
    return new Schema2([...this.tags, ...flatTags]);
  }
};
var FAILSAFE_SCHEMA = new Schema([
  strTag,
  seqTag,
  mapTag
]);
var JSON_SCHEMA = new Schema([
  ...FAILSAFE_SCHEMA.tags,
  nullJsonTag,
  boolJsonTag,
  intJsonTag,
  floatJsonTag
]);
var CORE_SCHEMA = new Schema([
  ...FAILSAFE_SCHEMA.tags,
  nullCoreTag,
  boolCoreTag,
  intCoreTag,
  floatCoreTag
]);
var YAML11_SCHEMA = new Schema([
  ...FAILSAFE_SCHEMA.tags,
  nullYaml11Tag,
  boolYaml11Tag,
  intYaml11Tag,
  floatYaml11Tag,
  timestampTag,
  mergeTag,
  binaryTag,
  omapTag,
  pairsTag,
  setTag
]);
var DUMP_SCHEMA = YAML11_SCHEMA.withTags({
  ...intYaml11Tag,
  resolve: (source, isExplicit, tagName) => {
    const result = intYaml11Tag.resolve(source, isExplicit, tagName);
    return result === NOT_RESOLVED ? intCoreTag.resolve(source, isExplicit, tagName) : result;
  }
}, {
  ...floatYaml11Tag,
  resolve: (source, isExplicit, tagName) => {
    const result = floatYaml11Tag.resolve(source, isExplicit, tagName);
    return result === NOT_RESOLVED ? floatCoreTag.resolve(source, isExplicit, tagName) : result;
  }
});
var realMapTag = defineMappingTag("tag:yaml.org,2002:map", {
  create: () => /* @__PURE__ */ new Map(),
  addPair: (container, key, value) => {
    container.set(key, value);
    return "";
  },
  has: (container, key) => container.has(key),
  keys: (container) => container.keys(),
  get: (container, key) => container.get(key),
  identify: (data) => data instanceof Map || isPlainObject(data),
  represent: (data) => {
    if (data instanceof Map) return data;
    const map = /* @__PURE__ */ new Map();
    const obj = data;
    for (const key of Object.keys(obj)) map.set(key, obj[key]);
    return map;
  }
});
function normalizeKey(key) {
  if (Array.isArray(key)) {
    const array = Array.prototype.slice.call(key);
    for (let index = 0; index < array.length; index++) {
      if (Array.isArray(array[index])) return null;
      if (typeof array[index] === "object" && Object.prototype.toString.call(array[index]) === "[object Object]") array[index] = "[object Object]";
    }
    return String(array);
  }
  if (typeof key === "object" && Object.prototype.toString.call(key) === "[object Object]") return "[object Object]";
  return String(key);
}
var legacyMapTag = defineMappingTag("tag:yaml.org,2002:map", {
  create: () => ({}),
  identify: isPlainObject,
  represent: (o) => {
    const map = /* @__PURE__ */ new Map();
    for (const key of Object.keys(o)) map.set(key, o[key]);
    return map;
  },
  addPair: (container, key, value) => {
    const normalizedKey = normalizeKey(key);
    if (normalizedKey === null) return "nested arrays are not supported inside keys";
    if (normalizedKey === "__proto__") Object.defineProperty(container, normalizedKey, {
      value,
      enumerable: true,
      configurable: true,
      writable: true
    });
    else container[normalizedKey] = value;
    return "";
  },
  has: (container, key) => {
    const normalizedKey = normalizeKey(key);
    return normalizedKey !== null && Object.prototype.hasOwnProperty.call(container, normalizedKey);
  },
  keys: (container) => Object.keys(container),
  get: (container, key) => {
    const normalizedKey = String(key);
    if (!Object.prototype.hasOwnProperty.call(container, normalizedKey)) return null;
    return container[normalizedKey];
  }
});
var DEFAULT_SNIPPET_OPTIONS = {
  maxLength: 79,
  indent: 1,
  linesBefore: 3,
  linesAfter: 2
};
function getLine(buffer, lineStart, lineEnd, position, maxLineLength) {
  let head = "";
  let tail = "";
  const maxHalfLength = Math.floor(maxLineLength / 2) - 1;
  if (position - lineStart > maxHalfLength) {
    head = " ... ";
    lineStart = position - maxHalfLength + head.length;
  }
  if (lineEnd - position > maxHalfLength) {
    tail = " ...";
    lineEnd = position + maxHalfLength - tail.length;
  }
  return {
    str: head + buffer.slice(lineStart, lineEnd).replace(/\t/g, "\u2192") + tail,
    pos: position - lineStart + head.length
  };
}
function padStart(string, max) {
  return " ".repeat(Math.max(max - string.length, 0)) + string;
}
function makeSnippet(mark, options) {
  if (!mark.buffer) return null;
  const opts = {
    ...DEFAULT_SNIPPET_OPTIONS,
    ...options
  };
  const re = /\r?\n|\r|\0/g;
  const lineStarts = [0];
  const lineEnds = [];
  let match;
  let foundLineNo = -1;
  while (match = re.exec(mark.buffer)) {
    lineEnds.push(match.index);
    lineStarts.push(match.index + match[0].length);
    if (mark.position <= match.index && foundLineNo < 0) foundLineNo = lineStarts.length - 2;
  }
  if (foundLineNo < 0) foundLineNo = lineStarts.length - 1;
  let result = "";
  const lineNoLength = Math.min(mark.line + opts.linesAfter, lineEnds.length).toString().length;
  const maxLineLength = opts.maxLength - (opts.indent + lineNoLength + 3);
  for (let i = 1; i <= opts.linesBefore; i++) {
    if (foundLineNo - i < 0) break;
    const line2 = getLine(mark.buffer, lineStarts[foundLineNo - i], lineEnds[foundLineNo - i], mark.position - (lineStarts[foundLineNo] - lineStarts[foundLineNo - i]), maxLineLength);
    result = `${" ".repeat(opts.indent)}${padStart((mark.line - i + 1).toString(), lineNoLength)} | ${line2.str}
${result}`;
  }
  const line = getLine(mark.buffer, lineStarts[foundLineNo], lineEnds[foundLineNo], mark.position, maxLineLength);
  result += `${" ".repeat(opts.indent)}${padStart((mark.line + 1).toString(), lineNoLength)} | ${line.str}
`;
  result += `${"-".repeat(opts.indent + lineNoLength + 3 + line.pos)}^
`;
  for (let i = 1; i <= opts.linesAfter; i++) {
    if (foundLineNo + i >= lineEnds.length) break;
    const line2 = getLine(mark.buffer, lineStarts[foundLineNo + i], lineEnds[foundLineNo + i], mark.position - (lineStarts[foundLineNo] - lineStarts[foundLineNo + i]), maxLineLength);
    result += `${" ".repeat(opts.indent)}${padStart((mark.line + i + 1).toString(), lineNoLength)} | ${line2.str}
`;
  }
  return result.replace(/\n$/, "");
}
function formatError(exception, compact) {
  let where = "";
  if (!exception.mark) return exception.reason;
  if (exception.mark.name) where += `in "${exception.mark.name}" `;
  where += `(${exception.mark.line + 1}:${exception.mark.column + 1})`;
  if (!compact && exception.mark.snippet) where += `

${exception.mark.snippet}`;
  return `${exception.reason} ${where}`;
}
var YAMLException = class YAMLException2 extends Error {
  reason;
  mark;
  /**
  * Optional `mark` contains source snippet data. Usually, use
  * {@link YAMLException.throwAt} instead of passing it directly.
  */
  constructor(reason, mark) {
    super();
    this.name = "YAMLException";
    this.reason = reason;
    this.mark = mark;
    this.message = formatError(this, false);
    if (Error.captureStackTrace) Error.captureStackTrace(this, this.constructor);
  }
  /**
  * Returns the formatted error, omitting the source snippet in compact mode.
  */
  toString(compact) {
    return `${this.name}: ${formatError(this, compact)}`;
  }
  /**
  * Builds a YAMLException with a source snippet and throws it. `source` is
  * the raw input text; `position` is an offset into it.
  */
  static throwAt(source, position, message, filename = "") {
    let line = 0;
    let lineStart = 0;
    for (let index = 0; index < position; index++) {
      const ch = source.charCodeAt(index);
      if (ch === 10) {
        line++;
        lineStart = index + 1;
      } else if (ch === 13) {
        line++;
        if (source.charCodeAt(index + 1) === 10) index++;
        lineStart = index + 1;
      }
    }
    const mark = {
      name: filename,
      buffer: source,
      position,
      line,
      column: position - lineStart
    };
    mark.snippet = makeSnippet(mark);
    throw new YAMLException2(message, mark);
  }
};
var EVENT_ID = {
  DOCUMENT: 1,
  SEQUENCE: 2,
  MAPPING: 3,
  SCALAR: 4,
  ALIAS: 5,
  POP: 6
};
var SCALAR_STYLE = {
  PLAIN: 1,
  SINGLE_QUOTED: 2,
  DOUBLE_QUOTED: 3,
  LITERAL_BLOCK: 4,
  FOLDED_BLOCK: 5
};
var COLLECTION_STYLE = {
  BLOCK: 1,
  FLOW: 2
};
var CHOMPING_MODE = {
  CLIP: 1,
  STRIP: 2,
  KEEP: 3
};
var NO_RANGE$3 = -1;
function simpleEscapeSequence(c) {
  switch (c) {
    case 48:
      return "\0";
    case 97:
      return "\x07";
    case 98:
      return "\b";
    case 116:
      return "	";
    case 9:
      return "	";
    case 110:
      return "\n";
    case 118:
      return "\v";
    case 102:
      return "\f";
    case 114:
      return "\r";
    case 101:
      return "\x1B";
    case 32:
      return " ";
    case 34:
      return '"';
    case 47:
      return "/";
    case 92:
      return "\\";
    case 78:
      return "\x85";
    case 95:
      return "\xA0";
    case 76:
      return "\u2028";
    case 80:
      return "\u2029";
    default:
      return "";
  }
}
var simpleEscapeCheck = new Array(256);
var simpleEscapeMap = new Array(256);
for (let i = 0; i < 256; i++) {
  simpleEscapeCheck[i] = simpleEscapeSequence(i) ? 1 : 0;
  simpleEscapeMap[i] = simpleEscapeSequence(i);
}
function charFromCodepoint(c) {
  if (c <= 65535) return String.fromCharCode(c);
  return String.fromCharCode((c - 65536 >> 10) + 55296, (c - 65536 & 1023) + 56320);
}
function fromHexCode$1(c) {
  if (c >= 48 && c <= 57) return c - 48;
  return (c | 32) - 97 + 10;
}
function escapedHexLen$1(c) {
  if (c === 120) return 2;
  if (c === 117) return 4;
  return 8;
}
function skipFoldedBreaks(input, position, end) {
  let breaks = 0;
  while (position < end) {
    const ch = input.charCodeAt(position);
    if (ch === 10) {
      breaks++;
      position++;
    } else if (ch === 13) {
      breaks++;
      position++;
      if (input.charCodeAt(position) === 10) position++;
    } else if (ch === 32 || ch === 9) position++;
    else break;
  }
  return {
    position,
    breaks
  };
}
function foldedBreaks(count) {
  if (count === 1) return " ";
  return "\n".repeat(count - 1);
}
function getPlainValue(input, start, end) {
  let result = "";
  let position = start;
  let captureStart = start;
  let captureEnd = start;
  while (position < end) {
    const ch = input.charCodeAt(position);
    if (ch === 10 || ch === 13) {
      result += input.slice(captureStart, captureEnd);
      const fold = skipFoldedBreaks(input, position, end);
      result += foldedBreaks(fold.breaks);
      position = captureStart = captureEnd = fold.position;
    } else {
      position++;
      if (ch !== 32 && ch !== 9) captureEnd = position;
    }
  }
  return result + input.slice(captureStart, captureEnd);
}
function getSingleQuotedValue(input, start, end) {
  let result = "";
  let position = start;
  let captureStart = start;
  let captureEnd = start;
  while (position < end) {
    const ch = input.charCodeAt(position);
    if (ch === 39) {
      result += input.slice(captureStart, position) + "'";
      position += 2;
      captureStart = captureEnd = position;
    } else if (ch === 10 || ch === 13) {
      result += input.slice(captureStart, captureEnd);
      const fold = skipFoldedBreaks(input, position, end);
      result += foldedBreaks(fold.breaks);
      position = captureStart = captureEnd = fold.position;
    } else {
      position++;
      if (ch !== 32 && ch !== 9) captureEnd = position;
    }
  }
  return result + input.slice(captureStart, end);
}
function getDoubleQuotedValue(input, start, end) {
  let result = "";
  let position = start;
  let captureStart = start;
  let captureEnd = start;
  while (position < end) {
    const ch = input.charCodeAt(position);
    if (ch === 92) {
      result += input.slice(captureStart, position);
      position++;
      const escaped = input.charCodeAt(position);
      if (escaped === 10 || escaped === 13) position = skipFoldedBreaks(input, position, end).position;
      else if (escaped < 256 && simpleEscapeCheck[escaped]) {
        result += simpleEscapeMap[escaped];
        position++;
      } else {
        let hexLength = escapedHexLen$1(escaped);
        let hexResult = 0;
        for (; hexLength > 0; hexLength--) {
          position++;
          const digit = fromHexCode$1(input.charCodeAt(position));
          hexResult = (hexResult << 4) + digit;
        }
        result += charFromCodepoint(hexResult);
        position++;
      }
      captureStart = captureEnd = position;
    } else if (ch === 10 || ch === 13) {
      result += input.slice(captureStart, captureEnd);
      const fold = skipFoldedBreaks(input, position, end);
      result += foldedBreaks(fold.breaks);
      position = captureStart = captureEnd = fold.position;
    } else {
      position++;
      if (ch !== 32 && ch !== 9) captureEnd = position;
    }
  }
  return result + input.slice(captureStart, end);
}
function getBlockValue(input, start, end, indent, chomping, folded) {
  const textIndent = indent < 0 ? 0 : indent;
  const region = input.slice(start, end).replace(/\r\n?/g, "\n");
  const lines = region === "" ? [] : (region.endsWith("\n") ? region.slice(0, -1) : region).split("\n");
  let result = "";
  let didReadContent = false;
  let emptyLines = 0;
  let atMoreIndented = false;
  for (const line of lines) {
    let column = 0;
    while (column < textIndent && line.charCodeAt(column) === 32) column++;
    if (indent < 0 || column >= line.length) {
      emptyLines++;
      continue;
    }
    const content = line.slice(textIndent);
    const first = content.charCodeAt(0);
    if (folded) {
      if (first === 32 || first === 9) {
        atMoreIndented = true;
        result += "\n".repeat(didReadContent ? 1 + emptyLines : emptyLines);
      } else if (atMoreIndented) {
        atMoreIndented = false;
        result += "\n".repeat(emptyLines + 1);
      } else if (emptyLines === 0) {
        if (didReadContent) result += " ";
      } else result += "\n".repeat(emptyLines);
    } else result += "\n".repeat(didReadContent ? 1 + emptyLines : emptyLines);
    result += content;
    didReadContent = true;
    emptyLines = 0;
  }
  if (chomping === CHOMPING_MODE.KEEP) result += "\n".repeat(didReadContent ? 1 + emptyLines : emptyLines);
  else if (chomping !== CHOMPING_MODE.STRIP) {
    if (didReadContent) result += "\n";
  }
  return result;
}
function getScalarValue(input, scalar) {
  if (scalar.valueStart === NO_RANGE$3) return "";
  const { valueStart, valueEnd } = scalar;
  if (scalar.fast) return input.slice(valueStart, valueEnd);
  switch (scalar.style) {
    case SCALAR_STYLE.SINGLE_QUOTED:
      return getSingleQuotedValue(input, valueStart, valueEnd);
    case SCALAR_STYLE.DOUBLE_QUOTED:
      return getDoubleQuotedValue(input, valueStart, valueEnd);
    case SCALAR_STYLE.LITERAL_BLOCK:
      return getBlockValue(input, valueStart, valueEnd, scalar.indent, scalar.chomping, false);
    case SCALAR_STYLE.FOLDED_BLOCK:
      return getBlockValue(input, valueStart, valueEnd, scalar.indent, scalar.chomping, true);
    default:
      return getPlainValue(input, valueStart, valueEnd);
  }
}
var DEFAULT_TAG_HANDLERS = Object.assign(/* @__PURE__ */ Object.create(null), {
  "!": "!",
  "!!": "tag:yaml.org,2002:"
});
var TAG_SUFFIX_CHARS = "-#;/?:@&=+$_.~*'()";
var TAG_URI_CHARS = TAG_SUFFIX_CHARS + "!,[]";
function tagPercentDecode(source) {
  let result = "";
  let index = 0;
  while (index < source.length) {
    if (source.charCodeAt(index) !== 37) {
      result += source[index++];
      continue;
    }
    let ch = parseInt(source.slice(index + 1, index + 3), 16);
    index += 3;
    if (ch >= 192) {
      let remaining = ch < 224 ? 1 : ch < 240 ? 2 : 3;
      ch &= (1 << 6 - remaining) - 1;
      while (remaining-- > 0) {
        ch = ch << 6 | parseInt(source.slice(index + 1, index + 3), 16) & 63;
        index += 3;
      }
    }
    if (ch < 65536) result += String.fromCharCode(ch);
    else {
      ch -= 65536;
      result += String.fromCharCode(55296 | ch >> 10, 56320 | ch & 1023);
    }
  }
  return result;
}
function tagNameFull(rawTag, tagHandlers) {
  if (rawTag.startsWith("!<") && rawTag.endsWith(">")) return tagPercentDecode(rawTag.slice(2, -1));
  const handleEnd = rawTag.indexOf("!", 1);
  const handle = handleEnd === -1 ? "!" : rawTag.slice(0, handleEnd + 1);
  return tagPercentDecode(tagHandlers?.[handle] ?? DEFAULT_TAG_HANDLERS[handle] ?? handle) + tagPercentDecode(rawTag.slice(handle.length));
}
var NO_RANGE$2 = -1;
var MERGE_TAG_NAME = "tag:yaml.org,2002:merge";
var DEFAULT_CONSTRUCTOR_OPTIONS = {
  filename: "",
  schema: CORE_SCHEMA,
  json: false,
  maxTotalMergeKeys: 1e4,
  maxAliases: -1
};
function eventPosition$1(event) {
  if ("tagStart" in event && event.tagStart !== NO_RANGE$2) return event.tagStart;
  if ("anchorStart" in event && event.anchorStart !== NO_RANGE$2) return event.anchorStart;
  if ("valueStart" in event && event.valueStart !== NO_RANGE$2) return event.valueStart;
  if ("start" in event) return event.start;
  return 0;
}
function throwError$1(state, message) {
  YAMLException.throwAt(state.source, state.position, message, state.filename);
}
function finalizeCollection(state, position, tag, carrier) {
  try {
    return tag.finalize(carrier);
  } catch (error) {
    if (error instanceof YAMLException) throw error;
    YAMLException.throwAt(state.source, position, error instanceof Error ? error.message : String(error), state.filename);
  }
}
function constructScalar(state, event) {
  const source = getScalarValue(state.source, event);
  const rawTag = event.tagStart === NO_RANGE$2 ? "" : state.source.slice(event.tagStart, event.tagEnd);
  const strTag2 = state.schema.defaultScalarTag;
  if (rawTag !== "") {
    if (rawTag === "!") return {
      value: source,
      tag: strTag2
    };
    const tagName = tagNameFull(rawTag, state.tagHandlers);
    const scalarTag = state.schema.lookupScalarTag(tagName);
    if (scalarTag) {
      const result = scalarTag.resolve(source, true, tagName);
      if (result === NOT_RESOLVED) throwError$1(state, `cannot resolve a node with !<${tagName}> explicit tag`);
      return {
        value: result,
        tag: scalarTag
      };
    }
    const collectionTagDef = state.schema.lookupMappingTag(tagName) ?? state.schema.lookupSequenceTag(tagName);
    if (collectionTagDef) {
      if (source !== "") throwError$1(state, `cannot resolve a node with !<${tagName}> explicit tag`);
      const carrier = collectionTagDef.create(tagName);
      return {
        value: collectionTagDef.carrierIsResult ? carrier : finalizeCollection(state, state.position, collectionTagDef, carrier),
        tag: collectionTagDef
      };
    }
    throwError$1(state, `unknown scalar tag !<${tagName}>`);
  }
  if (event.style === SCALAR_STYLE.PLAIN) return state.schema.resolveImplicitScalarTag(source);
  return {
    value: strTag2.resolve(source, false, strTag2.tagName),
    tag: strTag2
  };
}
function collectionTagName(state, event, defaultTagName) {
  const rawTag = event.tagStart === NO_RANGE$2 ? "" : state.source.slice(event.tagStart, event.tagEnd);
  return rawTag === "" || rawTag === "!" ? defaultTagName : tagNameFull(rawTag, state.tagHandlers);
}
function isMappingTag(tag) {
  return tag.nodeKind === "mapping";
}
function chargeMergeWork(state) {
  state.totalMergeKeys++;
  if (state.maxTotalMergeKeys !== -1 && state.totalMergeKeys > state.maxTotalMergeKeys) throwError$1(state, `merge keys exceeded maxTotalMergeKeys (${state.maxTotalMergeKeys})`);
}
function mergeKeys(state, frame, source, sourceTag) {
  chargeMergeWork(state);
  for (const sourceKey of sourceTag.keys(source)) {
    chargeMergeWork(state);
    if (frame.tag.has(frame.value, sourceKey)) continue;
    const err = frame.tag.addPair(frame.value, sourceKey, sourceTag.get(source, sourceKey));
    if (err) throwError$1(state, err);
    frame.overridable ??= /* @__PURE__ */ new Set();
    frame.overridable.add(sourceKey);
  }
}
function mergeSource(state, frame, source, sourceTag) {
  state.position = frame.keyPosition;
  if (isMappingTag(sourceTag)) mergeKeys(state, frame, source, sourceTag);
  else if (sourceTag.nodeKind === "sequence" && Array.isArray(source)) {
    if (source.length > 100) throwError$1(state, "abnormal merge sequence size");
    for (const element of source) {
      const elementTag = state.nodeTags.get(element);
      if (!elementTag) throwError$1(state, "cannot merge mappings; the provided source object is unacceptable");
      mergeKeys(state, frame, element, elementTag);
    }
  } else throwError$1(state, "cannot merge mappings; the provided source object is unacceptable");
}
function addMappingValue(state, frame, key, value, tag) {
  state.position = frame.keyPosition;
  if (frame.keyIsMerge) {
    mergeSource(state, frame, value, tag);
    return;
  }
  if (!state.json && frame.tag.has(frame.value, key) && !frame.overridable?.has(key)) throwError$1(state, "duplicated mapping key");
  const err = frame.tag.addPair(frame.value, key, value);
  if (err) throwError$1(state, err);
  frame.overridable?.delete(key);
}
function addValue(state, value, tag) {
  const frame = state.frames[state.frames.length - 1];
  if (frame.kind === "document") {
    frame.value = value;
    frame.hasValue = true;
  } else if (frame.kind === "sequence") {
    if (isMappingTag(tag)) state.nodeTags.set(value, tag);
    const err = frame.tag.addItem(frame.value, value, frame.index++);
    if (err) throwError$1(state, err);
  } else if (frame.hasKey) {
    const key = frame.key;
    frame.key = void 0;
    frame.hasKey = false;
    addMappingValue(state, frame, key, value, tag);
  } else {
    frame.key = value;
    frame.keyPosition = state.position;
    frame.hasKey = true;
    frame.keyIsMerge = tag.tagName === MERGE_TAG_NAME;
  }
}
function storeAnchor(state, event, value, tag, isValueFinal) {
  if (event.anchorStart !== NO_RANGE$2) {
    const anchor = {
      value,
      tag,
      isValueFinal
    };
    state.anchors.set(state.source.slice(event.anchorStart, event.anchorEnd), anchor);
    return anchor;
  }
  return null;
}
function constructFromEvents(events, options) {
  const state = {
    ...DEFAULT_CONSTRUCTOR_OPTIONS,
    ...options,
    events,
    documents: [],
    eventIndex: 0,
    position: 0,
    frames: [],
    anchors: /* @__PURE__ */ new Map(),
    nodeTags: /* @__PURE__ */ new Map(),
    tagHandlers: /* @__PURE__ */ Object.create(null),
    totalMergeKeys: 0,
    aliasCount: 0
  };
  while (state.eventIndex < state.events.length) {
    const event = state.events[state.eventIndex++];
    state.position = eventPosition$1(event);
    switch (event.type) {
      case EVENT_ID.DOCUMENT:
        state.anchors = /* @__PURE__ */ new Map();
        state.nodeTags = /* @__PURE__ */ new Map();
        state.aliasCount = 0;
        state.tagHandlers = /* @__PURE__ */ Object.create(null);
        for (const directive of event.directives) if (directive.kind === "tag") state.tagHandlers[directive.handle] = directive.prefix;
        state.frames.push({
          kind: "document",
          position: state.position,
          value: void 0,
          hasValue: false
        });
        break;
      case EVENT_ID.SCALAR: {
        const { value, tag } = constructScalar(state, event);
        storeAnchor(state, event, value, tag, true);
        addValue(state, value, tag);
        break;
      }
      case EVENT_ID.SEQUENCE: {
        const tagName = collectionTagName(state, event, "tag:yaml.org,2002:seq");
        const tag = state.schema.lookupSequenceTag(tagName);
        if (!tag) throwError$1(state, `unknown sequence tag !<${tagName}>`);
        const value = tag.create(tagName);
        const anchor = storeAnchor(state, event, value, tag, tag.carrierIsResult);
        state.frames.push({
          kind: "sequence",
          position: state.position,
          value,
          tag,
          anchor,
          index: 0
        });
        break;
      }
      case EVENT_ID.MAPPING: {
        const tagName = collectionTagName(state, event, "tag:yaml.org,2002:map");
        const tag = state.schema.lookupMappingTag(tagName);
        if (!tag) throwError$1(state, `unknown mapping tag !<${tagName}>`);
        const value = tag.create(tagName);
        const anchor = storeAnchor(state, event, value, tag, tag.carrierIsResult);
        state.frames.push({
          kind: "mapping",
          position: state.position,
          value,
          tag,
          anchor,
          key: void 0,
          keyPosition: state.position,
          hasKey: false,
          keyIsMerge: false,
          overridable: null
        });
        break;
      }
      case EVENT_ID.ALIAS: {
        if (state.maxAliases !== -1 && ++state.aliasCount > state.maxAliases) throwError$1(state, `aliases exceeded maxAliases (${state.maxAliases})`);
        const name = state.source.slice(event.anchorStart, event.anchorEnd);
        const anchor = state.anchors.get(name);
        if (!anchor) throwError$1(state, `unidentified alias "${name}"`);
        if (!anchor.isValueFinal) throwError$1(state, `recursive alias "${name}" is not supported for tag ${anchor.tag.tagName} because it uses finalize()`);
        addValue(state, anchor.value, anchor.tag);
        break;
      }
      case EVENT_ID.POP: {
        const frame = state.frames.pop();
        if (frame.kind === "mapping" && frame.hasKey) {
          state.position = frame.keyPosition;
          throwError$1(state, "incomplete mapping pair in event stream");
        }
        if (frame.kind === "document") state.documents.push(frame.value);
        else {
          const value = frame.tag.carrierIsResult ? frame.value : finalizeCollection(state, frame.position, frame.tag, frame.value);
          if (frame.anchor) {
            frame.anchor.value = value;
            frame.anchor.isValueFinal = true;
          }
          addValue(state, value, frame.tag);
        }
        break;
      }
    }
  }
  return state.documents;
}
var NO_RANGE$1 = -1;
var HAS_OWN = Object.prototype.hasOwnProperty;
var CONTEXT_FLOW_IN = 1;
var CONTEXT_FLOW_OUT = 2;
var CONTEXT_BLOCK_IN = 3;
var CONTEXT_BLOCK_OUT = 4;
var PATTERN_NON_PRINTABLE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x84\x86-\x9F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:[^\uD800-\uDBFF]|^)[\uDC00-\uDFFF]/;
var PATTERN_FLOW_INDICATORS = /[,\[\]{}]/;
var PATTERN_TAG_HANDLE = /^(?:!|!!|![0-9A-Za-z-]+!)$/;
var NS_URI_CHAR = String.raw`(?:%[0-9A-Fa-f]{2}|[0-9A-Za-z\-#;/?:@&=+$,_.!~*'()\[\]])`;
var NS_TAG_CHAR = String.raw`(?:%[0-9A-Fa-f]{2}|[0-9A-Za-z\-#;/?:@&=+$.~*'()_])`;
var PATTERN_TAG_URI = new RegExp(`^(?:${NS_URI_CHAR})*$`);
var PATTERN_TAG_SUFFIX = new RegExp(`^(?:${NS_TAG_CHAR})+$`);
var PATTERN_TAG_PREFIX = new RegExp(`^(?:!(?:${NS_URI_CHAR})*|${NS_TAG_CHAR}(?:${NS_URI_CHAR})*)$`);
var DEFAULT_PARSER_OPTIONS = {
  filename: "",
  maxDepth: 100
};
function addDocumentEvent(state, explicitStart, explicitEnd) {
  state.events.push({
    type: EVENT_ID.DOCUMENT,
    explicitStart,
    explicitEnd,
    directives: state.directives
  });
}
function addSequenceEvent(state, start, anchorStart, anchorEnd, tagStart, tagEnd, style) {
  state.events.push({
    type: EVENT_ID.SEQUENCE,
    start,
    anchorStart,
    anchorEnd,
    tagStart,
    tagEnd,
    style
  });
}
function addMappingEvent(state, start, anchorStart, anchorEnd, tagStart, tagEnd, style) {
  state.events.push({
    type: EVENT_ID.MAPPING,
    start,
    anchorStart,
    anchorEnd,
    tagStart,
    tagEnd,
    style
  });
}
function insertFlowPairMappingEvent(state, snapshot) {
  state.events.splice(snapshot.eventsLength, 0, {
    type: EVENT_ID.MAPPING,
    start: snapshot.position,
    anchorStart: NO_RANGE$1,
    anchorEnd: NO_RANGE$1,
    tagStart: NO_RANGE$1,
    tagEnd: NO_RANGE$1,
    style: COLLECTION_STYLE.FLOW
  });
}
function addScalarEvent(state, valueStart, valueEnd, anchorStart, anchorEnd, tagStart, tagEnd, style, chomping = CHOMPING_MODE.CLIP, indent = -1, fast = false) {
  state.events.push({
    type: EVENT_ID.SCALAR,
    valueStart,
    valueEnd,
    anchorStart,
    anchorEnd,
    tagStart,
    tagEnd,
    style,
    chomping,
    indent,
    fast
  });
}
function addAliasEvent(state, anchorStart, anchorEnd) {
  state.events.push({
    type: EVENT_ID.ALIAS,
    anchorStart,
    anchorEnd
  });
}
function addPopEvent(state) {
  state.events.push({ type: EVENT_ID.POP });
}
function addEmptyScalarEvent(state) {
  addScalarEvent(state, NO_RANGE$1, NO_RANGE$1, NO_RANGE$1, NO_RANGE$1, NO_RANGE$1, NO_RANGE$1, SCALAR_STYLE.PLAIN);
}
function emptyProperties() {
  return {
    anchorStart: NO_RANGE$1,
    anchorEnd: NO_RANGE$1,
    tagStart: NO_RANGE$1,
    tagEnd: NO_RANGE$1
  };
}
function snapshotState(state) {
  return {
    position: state.position,
    line: state.line,
    lineStart: state.lineStart,
    lineIndent: state.lineIndent,
    firstTabInLine: state.firstTabInLine,
    eventsLength: state.events.length
  };
}
function restoreState(state, snapshot) {
  state.position = snapshot.position;
  state.line = snapshot.line;
  state.lineStart = snapshot.lineStart;
  state.lineIndent = snapshot.lineIndent;
  state.firstTabInLine = snapshot.firstTabInLine;
  state.events.length = snapshot.eventsLength;
}
function throwError(state, message) {
  YAMLException.throwAt(state.input.slice(0, state.length), state.position, message, state.filename);
}
function isEol(c) {
  return c === 10 || c === 13;
}
function isWhiteSpace(c) {
  return c === 9 || c === 32;
}
function isWsOrEol(c) {
  return isWhiteSpace(c) || isEol(c);
}
function isWsOrEolOrEnd(c) {
  return c === 0 || isWsOrEol(c);
}
function isFlowIndicator(c) {
  return c === 44 || c === 91 || c === 93 || c === 123 || c === 125;
}
function fromDecimalCode(c) {
  return c >= 48 && c <= 57 ? c - 48 : -1;
}
function fromHexCode(c) {
  if (c >= 48 && c <= 57) return c - 48;
  const lc = c | 32;
  if (lc >= 97 && lc <= 102) return lc - 97 + 10;
  return -1;
}
function escapedHexLen(c) {
  if (c === 120) return 2;
  if (c === 117) return 4;
  if (c === 85) return 8;
  return 0;
}
function isSimpleEscape(c) {
  return c === 48 || c === 97 || c === 98 || c === 116 || c === 9 || c === 110 || c === 118 || c === 102 || c === 114 || c === 101 || c === 32 || c === 34 || c === 47 || c === 92 || c === 78 || c === 95 || c === 76 || c === 80;
}
function consumeLineBreak(state) {
  if (state.input.charCodeAt(state.position) === 10) state.position++;
  else {
    state.position++;
    if (state.input.charCodeAt(state.position) === 10) state.position++;
  }
  state.line++;
  state.lineStart = state.position;
  state.lineIndent = 0;
  state.firstTabInLine = -1;
}
function skipSeparationSpace(state, allowComments) {
  let lineBreaks = 0;
  let ch = state.input.charCodeAt(state.position);
  let hasSeparation = state.position === state.lineStart || isWsOrEol(state.input.charCodeAt(state.position - 1));
  while (ch !== 0) {
    while (isWhiteSpace(ch)) {
      hasSeparation = true;
      if (ch === 9 && state.firstTabInLine === -1) state.firstTabInLine = state.position;
      ch = state.input.charCodeAt(++state.position);
    }
    if (allowComments && hasSeparation && ch === 35) do
      ch = state.input.charCodeAt(++state.position);
    while (!isEol(ch) && ch !== 0);
    if (!isEol(ch)) break;
    consumeLineBreak(state);
    lineBreaks++;
    hasSeparation = true;
    ch = state.input.charCodeAt(state.position);
    while (ch === 32) {
      state.lineIndent++;
      ch = state.input.charCodeAt(++state.position);
    }
  }
  return lineBreaks;
}
function testDocumentSeparator(state, position = state.position) {
  const ch = state.input.charCodeAt(position);
  if ((ch === 45 || ch === 46) && ch === state.input.charCodeAt(position + 1) && ch === state.input.charCodeAt(position + 2)) {
    const following = state.input.charCodeAt(position + 3);
    return following === 0 || isWsOrEol(following);
  }
  return false;
}
function skipByteOrderMark(state) {
  if (state.position === state.lineStart && state.input.charCodeAt(state.position) === 65279) {
    state.position++;
    state.lineStart = state.position;
  }
}
function testDocumentBoundary(state) {
  if (state.position !== state.lineStart) return false;
  if (testDocumentSeparator(state)) return true;
  if (state.input.charCodeAt(state.position) !== 65279) return false;
  const snapshot = snapshotState(state);
  skipByteOrderMark(state);
  skipSeparationSpace(state, true);
  const ch = state.input.charCodeAt(state.position);
  const result = state.position === state.lineStart && (ch === 37 || ch === 45 && testDocumentSeparator(state));
  restoreState(state, snapshot);
  return result;
}
function skipUntilLineEnd(state) {
  let ch = state.input.charCodeAt(state.position);
  while (ch !== 0 && !isEol(ch)) ch = state.input.charCodeAt(++state.position);
}
function checkPrintable(state, start, end) {
  const match = PATTERN_NON_PRINTABLE.exec(state.input.slice(start, end));
  if (match !== null) {
    state.position = start + match.index + match[0].length - 1;
    throwError(state, "the stream contains non-printable characters");
  }
}
function readTagProperty(state, props, inFlow) {
  if (state.input.charCodeAt(state.position) !== 33) return false;
  if (props.tagStart !== NO_RANGE$1) throwError(state, "duplication of a tag property");
  const start = state.position;
  let isVerbatim = false;
  let isNamed = false;
  let tagHandle = "!";
  let ch = state.input.charCodeAt(++state.position);
  if (ch === 60) {
    isVerbatim = true;
    ch = state.input.charCodeAt(++state.position);
  } else if (ch === 33) {
    isNamed = true;
    tagHandle = "!!";
    ch = state.input.charCodeAt(++state.position);
  }
  let suffixStart = state.position;
  let tagName;
  if (isVerbatim) {
    while (ch !== 0 && ch !== 62) ch = state.input.charCodeAt(++state.position);
    if (ch !== 62) throwError(state, "unexpected end of the stream within a verbatim tag");
    tagName = state.input.slice(suffixStart, state.position);
    state.position++;
  } else {
    while (ch !== 0 && !isWsOrEol(ch) && !(inFlow && isFlowIndicator(ch))) {
      if (ch === 33) {
        if (!isNamed) {
          tagHandle = state.input.slice(suffixStart - 1, state.position + 1);
          if (!PATTERN_TAG_HANDLE.test(tagHandle)) throwError(state, "named tag handle cannot contain such characters");
          isNamed = true;
          suffixStart = state.position + 1;
        } else throwError(state, "tag suffix cannot contain exclamation marks");
      }
      ch = state.input.charCodeAt(++state.position);
    }
    tagName = state.input.slice(suffixStart, state.position);
    if (PATTERN_FLOW_INDICATORS.test(tagName)) throwError(state, "tag suffix cannot contain flow indicator characters");
  }
  if (tagName && !(isVerbatim ? PATTERN_TAG_URI.test(tagName) : PATTERN_TAG_SUFFIX.test(tagName))) throwError(state, `tag name cannot contain such characters: ${tagName}`);
  if (!isVerbatim && tagHandle !== "!" && tagHandle !== "!!" && !HAS_OWN.call(state.tagHandlers, tagHandle)) throwError(state, `undeclared tag handle "${tagHandle}"`);
  props.tagStart = start;
  props.tagEnd = state.position;
  return true;
}
function readAnchorProperty(state, props) {
  if (state.input.charCodeAt(state.position) !== 38) return false;
  if (props.anchorStart !== NO_RANGE$1) throwError(state, "duplication of an anchor property");
  state.position++;
  const start = state.position;
  while (state.input.charCodeAt(state.position) !== 0 && !isWsOrEol(state.input.charCodeAt(state.position)) && !isFlowIndicator(state.input.charCodeAt(state.position))) state.position++;
  if (state.position === start) throwError(state, "name of an anchor node must contain at least one character");
  props.anchorStart = start;
  props.anchorEnd = state.position;
  return true;
}
function readAlias(state, props) {
  if (state.input.charCodeAt(state.position) !== 42) return false;
  if (props.anchorStart !== NO_RANGE$1 || props.tagStart !== NO_RANGE$1) throwError(state, "alias node should not have any properties");
  state.position++;
  const start = state.position;
  while (state.input.charCodeAt(state.position) !== 0 && !isWsOrEol(state.input.charCodeAt(state.position)) && !isFlowIndicator(state.input.charCodeAt(state.position))) state.position++;
  if (state.position === start) throwError(state, "name of an alias node must contain at least one character");
  addAliasEvent(state, start, state.position);
  return true;
}
function readFlowScalarBreak(state, nodeIndent) {
  skipSeparationSpace(state, false);
  if (state.lineIndent < nodeIndent) throwError(state, "deficient indentation");
}
function readSingleQuotedScalar(state, nodeIndent, props) {
  if (state.input.charCodeAt(state.position) !== 39) return false;
  state.position++;
  const start = state.position;
  let simple = true;
  while (state.input.charCodeAt(state.position) !== 0) {
    const ch = state.input.charCodeAt(state.position);
    if (ch === 39) {
      if (state.input.charCodeAt(state.position + 1) === 39) {
        simple = false;
        state.position += 2;
        continue;
      }
      const end = state.position;
      state.position++;
      addScalarEvent(state, start, end, props.anchorStart, props.anchorEnd, props.tagStart, props.tagEnd, SCALAR_STYLE.SINGLE_QUOTED, CHOMPING_MODE.CLIP, -1, simple);
      return true;
    }
    if (isEol(ch)) {
      simple = false;
      readFlowScalarBreak(state, nodeIndent);
    } else if (state.position === state.lineStart && testDocumentSeparator(state)) throwError(state, "unexpected end of the document within a single quoted scalar");
    else if (ch !== 9 && ch < 32) throwError(state, "expected valid JSON character");
    else state.position++;
  }
  throwError(state, "unexpected end of the stream within a single quoted scalar");
}
function readDoubleQuotedScalar(state, nodeIndent, props) {
  if (state.input.charCodeAt(state.position) !== 34) return false;
  state.position++;
  const start = state.position;
  let simple = true;
  while (state.input.charCodeAt(state.position) !== 0) {
    const ch = state.input.charCodeAt(state.position);
    if (ch === 34) {
      const end = state.position;
      state.position++;
      addScalarEvent(state, start, end, props.anchorStart, props.anchorEnd, props.tagStart, props.tagEnd, SCALAR_STYLE.DOUBLE_QUOTED, CHOMPING_MODE.CLIP, -1, simple);
      return true;
    }
    if (ch === 92) {
      simple = false;
      const escaped = state.input.charCodeAt(++state.position);
      if (isEol(escaped)) readFlowScalarBreak(state, nodeIndent);
      else if (isSimpleEscape(escaped)) state.position++;
      else {
        let hexLength = escapedHexLen(escaped);
        if (hexLength === 0) throwError(state, "unknown escape sequence");
        while (hexLength-- > 0) {
          state.position++;
          if (fromHexCode(state.input.charCodeAt(state.position)) < 0) throwError(state, "expected hexadecimal character");
        }
        state.position++;
      }
    } else if (isEol(ch)) {
      simple = false;
      readFlowScalarBreak(state, nodeIndent);
    } else if (state.position === state.lineStart && testDocumentSeparator(state)) throwError(state, "unexpected end of the document within a double quoted scalar");
    else if (ch !== 9 && ch < 32) throwError(state, "expected valid JSON character");
    else state.position++;
  }
  throwError(state, "unexpected end of the stream within a double quoted scalar");
}
function readBlockScalar(state, parentIndent, props) {
  const ch = state.input.charCodeAt(state.position);
  let chomping = CHOMPING_MODE.CLIP;
  let indent = -1;
  let detectedIndent = false;
  if (ch !== 124 && ch !== 62) return false;
  const style = ch === 124 ? SCALAR_STYLE.LITERAL_BLOCK : SCALAR_STYLE.FOLDED_BLOCK;
  state.position++;
  while (state.input.charCodeAt(state.position) !== 0) {
    const current = state.input.charCodeAt(state.position);
    const digit = fromDecimalCode(current);
    if (current === 43 || current === 45) {
      if (chomping !== CHOMPING_MODE.CLIP) throwError(state, "repeat of a chomping mode identifier");
      chomping = current === 43 ? CHOMPING_MODE.KEEP : CHOMPING_MODE.STRIP;
      state.position++;
    } else if (digit >= 0) {
      if (digit === 0) throwError(state, "bad explicit indentation width of a block scalar; it cannot be less than one");
      if (detectedIndent) throwError(state, "repeat of an indentation width identifier");
      indent = parentIndent + digit - 1;
      detectedIndent = true;
      state.position++;
    } else break;
  }
  let hadWhitespace = false;
  while (isWhiteSpace(state.input.charCodeAt(state.position))) {
    hadWhitespace = true;
    state.position++;
  }
  if (hadWhitespace && state.input.charCodeAt(state.position) === 35) skipUntilLineEnd(state);
  if (isEol(state.input.charCodeAt(state.position))) consumeLineBreak(state);
  else if (state.input.charCodeAt(state.position) !== 0) throwError(state, "a line break is expected");
  let contentIndent = detectedIndent ? indent : -1;
  let maxLeadingIndent = 0;
  const valueStart = state.position;
  let valueEnd = state.position;
  while (state.input.charCodeAt(state.position) !== 0) {
    const linePosition = state.position;
    let column = 0;
    while (state.input.charCodeAt(linePosition + column) === 32) column++;
    const first = state.input.charCodeAt(linePosition + column);
    if (first === 0) {
      if (contentIndent >= 0) {
        if (column > contentIndent) valueEnd = linePosition + column;
      } else if (column > 0) valueEnd = linePosition + column;
      break;
    }
    if (testDocumentBoundary(state)) break;
    if (!detectedIndent && contentIndent === -1 && isEol(first)) maxLeadingIndent = Math.max(maxLeadingIndent, column);
    if (!detectedIndent && contentIndent === -1 && !isEol(first)) {
      if (first === 9 && column < parentIndent) {
        state.position = linePosition + column;
        throwError(state, "tab characters must not be used in indentation");
      }
      if (column >= parentIndent && column < maxLeadingIndent) {
        state.position = linePosition + column;
        throwError(state, "bad indentation of a mapping entry");
      }
    }
    if (contentIndent === -1 && first !== 0 && !isEol(first) && column < parentIndent) {
      state.lineIndent = column;
      state.position = linePosition + column;
      break;
    }
    if (!detectedIndent && first !== 0 && !isEol(first) && contentIndent === -1) contentIndent = column;
    const requiredIndent = contentIndent === -1 ? parentIndent + 1 : contentIndent;
    if (first !== 0 && !isEol(first) && column < requiredIndent) {
      state.lineIndent = column;
      state.position = linePosition + column;
      break;
    }
    skipUntilLineEnd(state);
    valueEnd = state.position;
    if (isEol(state.input.charCodeAt(state.position))) {
      consumeLineBreak(state);
      valueEnd = state.position;
    }
  }
  checkPrintable(state, valueStart, valueEnd);
  addScalarEvent(state, valueStart, valueEnd, props.anchorStart, props.anchorEnd, props.tagStart, props.tagEnd, style, chomping, contentIndent);
  return true;
}
function canStartPlainScalar(state, nodeContext) {
  const ch = state.input.charCodeAt(state.position);
  const inFlow = nodeContext === CONTEXT_FLOW_IN;
  if (ch === 0 || isWsOrEol(ch) || ch === 35 || ch === 38 || ch === 42 || ch === 33 || ch === 124 || ch === 62 || ch === 39 || ch === 34 || ch === 37 || ch === 64 || ch === 96 || isFlowIndicator(ch)) return false;
  if (ch === 63 || ch === 45) {
    const following = state.input.charCodeAt(state.position + 1);
    if (isWsOrEolOrEnd(following) || inFlow && isFlowIndicator(following)) return false;
  }
  return true;
}
function readPlainScalar(state, nodeIndent, nodeContext, props) {
  if (!canStartPlainScalar(state, nodeContext)) return false;
  const start = state.position;
  let end = state.position;
  let ch = state.input.charCodeAt(state.position);
  const inFlow = nodeContext === CONTEXT_FLOW_IN;
  let multiline = false;
  while (ch !== 0) {
    if (testDocumentBoundary(state)) break;
    if (ch === 58) {
      const following = state.input.charCodeAt(state.position + 1);
      if (isWsOrEolOrEnd(following) || inFlow && isFlowIndicator(following)) break;
    } else if (ch === 35) {
      if (isWsOrEol(state.input.charCodeAt(state.position - 1))) break;
    } else if (inFlow && isFlowIndicator(ch)) break;
    else if (isEol(ch)) {
      const savedPosition = state.position;
      const savedLine = state.line;
      const savedLineStart = state.lineStart;
      const savedLineIndent = state.lineIndent;
      skipSeparationSpace(state, false);
      if (state.lineIndent >= nodeIndent) {
        multiline = true;
        ch = state.input.charCodeAt(state.position);
        continue;
      }
      state.position = savedPosition;
      state.line = savedLine;
      state.lineStart = savedLineStart;
      state.lineIndent = savedLineIndent;
      break;
    }
    if (!isWhiteSpace(ch)) end = state.position + 1;
    ch = state.input.charCodeAt(++state.position);
  }
  if (end === start) return false;
  checkPrintable(state, start, end);
  addScalarEvent(state, start, end, props.anchorStart, props.anchorEnd, props.tagStart, props.tagEnd, SCALAR_STYLE.PLAIN, CHOMPING_MODE.CLIP, -1, !multiline);
  return true;
}
function skipFlowSeparationSpace(state, nodeIndent) {
  const startLine = state.line;
  skipSeparationSpace(state, true);
  if (state.line > startLine && state.lineIndent < nodeIndent || state.firstTabInLine !== -1 && state.lineIndent < nodeIndent) throwError(state, "deficient indentation");
}
function readFlowCollection(state, nodeIndent, props) {
  const ch = state.input.charCodeAt(state.position);
  const isMapping = ch === 123;
  const start = state.position;
  let readNext = true;
  if (ch !== 91 && ch !== 123) return false;
  const terminator = isMapping ? 125 : 93;
  if (isMapping) addMappingEvent(state, start, props.anchorStart, props.anchorEnd, props.tagStart, props.tagEnd, COLLECTION_STYLE.FLOW);
  else addSequenceEvent(state, start, props.anchorStart, props.anchorEnd, props.tagStart, props.tagEnd, COLLECTION_STYLE.FLOW);
  state.position++;
  while (state.input.charCodeAt(state.position) !== 0) {
    skipFlowSeparationSpace(state, nodeIndent);
    let ch2 = state.input.charCodeAt(state.position);
    if (ch2 === terminator) {
      state.position++;
      addPopEvent(state);
      return true;
    } else if (!readNext) throwError(state, "missed comma between flow collection entries");
    else if (ch2 === 44) throwError(state, "expected the node content, but found ','");
    let isPair = false;
    let isExplicitPair = false;
    if (ch2 === 63 && isWsOrEol(state.input.charCodeAt(state.position + 1))) {
      isPair = isExplicitPair = true;
      state.position += 1;
      skipFlowSeparationSpace(state, nodeIndent);
    }
    const entryLine = state.line;
    const entryStart = snapshotState(state);
    const keyWasRead = parseNode(state, nodeIndent, CONTEXT_FLOW_IN, false, true);
    skipFlowSeparationSpace(state, nodeIndent);
    ch2 = state.input.charCodeAt(state.position);
    if ((isMapping || isExplicitPair || state.line === entryLine) && ch2 === 58) {
      isPair = true;
      state.position++;
      skipFlowSeparationSpace(state, nodeIndent);
      if (!isMapping) {
        insertFlowPairMappingEvent(state, entryStart);
        if (!keyWasRead) addEmptyScalarEvent(state);
      } else if (!keyWasRead) addEmptyScalarEvent(state);
      if (!parseNode(state, nodeIndent, CONTEXT_FLOW_IN, false, true)) addEmptyScalarEvent(state);
      skipFlowSeparationSpace(state, nodeIndent);
      if (!isMapping) addPopEvent(state);
    } else if (isMapping && isPair) {
      if (!keyWasRead) addEmptyScalarEvent(state);
      addEmptyScalarEvent(state);
    } else if (isMapping) addEmptyScalarEvent(state);
    else if (isPair) {
      insertFlowPairMappingEvent(state, entryStart);
      if (!keyWasRead) addEmptyScalarEvent(state);
      addEmptyScalarEvent(state);
      addPopEvent(state);
    }
    ch2 = state.input.charCodeAt(state.position);
    if (ch2 === 44) {
      readNext = true;
      state.position++;
    } else readNext = false;
  }
  throwError(state, "unexpected end of the stream within a flow collection");
}
function readBlockSequence(state, nodeIndent, props) {
  if (state.firstTabInLine !== -1 || state.input.charCodeAt(state.position) !== 45 || !isWsOrEolOrEnd(state.input.charCodeAt(state.position + 1))) return false;
  addSequenceEvent(state, state.position, props.anchorStart, props.anchorEnd, props.tagStart, props.tagEnd, COLLECTION_STYLE.BLOCK);
  while (state.input.charCodeAt(state.position) === 45 && isWsOrEolOrEnd(state.input.charCodeAt(state.position + 1))) {
    if (state.firstTabInLine !== -1) {
      state.position = state.firstTabInLine;
      throwError(state, "tab characters must not be used in indentation");
    }
    const entryLine = state.line;
    state.position++;
    const hadBreak = skipSeparationSpace(state, true) > 0;
    if (state.firstTabInLine !== -1 && state.input.charCodeAt(state.position) === 45 && isWsOrEolOrEnd(state.input.charCodeAt(state.position + 1))) throwError(state, "bad indentation of a sequence entry");
    if (hadBreak && state.lineIndent <= nodeIndent) addEmptyScalarEvent(state);
    else parseNode(state, nodeIndent, CONTEXT_BLOCK_IN, false, true);
    skipSeparationSpace(state, true);
    if (state.lineIndent < nodeIndent || state.position >= state.length) break;
    if (state.lineIndent > nodeIndent) throwError(state, "bad indentation of a sequence entry");
    if (state.line === entryLine && state.input.charCodeAt(state.position) === 45 && isWsOrEolOrEnd(state.input.charCodeAt(state.position + 1))) throwError(state, "bad indentation of a sequence entry");
  }
  addPopEvent(state);
  return true;
}
function readBlockMapping(state, nodeIndent, flowIndent, props) {
  let atExplicitKey = false;
  let detected = false;
  let mappingOpened = false;
  let pendingExplicitKey = false;
  if (state.firstTabInLine !== -1) return false;
  let ch = state.input.charCodeAt(state.position);
  while (ch !== 0) {
    if (!atExplicitKey && state.firstTabInLine !== -1) {
      state.position = state.firstTabInLine;
      throwError(state, "tab characters must not be used in indentation");
    }
    const following = state.input.charCodeAt(state.position + 1);
    const entryLine = state.line;
    if ((ch === 63 || ch === 58) && isWsOrEolOrEnd(following)) {
      if (!mappingOpened) {
        addMappingEvent(state, state.position, props.anchorStart, props.anchorEnd, props.tagStart, props.tagEnd, COLLECTION_STYLE.BLOCK);
        mappingOpened = true;
      }
      if (ch === 63) {
        if (atExplicitKey) addEmptyScalarEvent(state);
        detected = true;
        atExplicitKey = true;
      } else if (atExplicitKey) atExplicitKey = false;
      else {
        addEmptyScalarEvent(state);
        detected = true;
        atExplicitKey = false;
      }
      state.position += 1;
      pendingExplicitKey = true;
    } else {
      if (atExplicitKey) {
        addEmptyScalarEvent(state);
        atExplicitKey = false;
      }
      const beforeKey = snapshotState(state);
      if (!parseNode(state, flowIndent, CONTEXT_FLOW_OUT, false, true)) break;
      if (state.line === entryLine) {
        ch = state.input.charCodeAt(state.position);
        while (isWhiteSpace(ch)) ch = state.input.charCodeAt(++state.position);
        if (ch === 58) {
          ch = state.input.charCodeAt(++state.position);
          if (!isWsOrEolOrEnd(ch)) throwError(state, "a whitespace character is expected after the key-value separator within a block mapping");
          if (!mappingOpened) {
            state.events.splice(beforeKey.eventsLength, 0, {
              type: EVENT_ID.MAPPING,
              start: beforeKey.position,
              anchorStart: props.anchorStart,
              anchorEnd: props.anchorEnd,
              tagStart: props.tagStart,
              tagEnd: props.tagEnd,
              style: COLLECTION_STYLE.BLOCK
            });
            mappingOpened = true;
          }
          detected = true;
          atExplicitKey = false;
          pendingExplicitKey = false;
        } else if (detected) throwError(state, "expected ':' after a mapping key");
        else {
          if (props.anchorStart !== NO_RANGE$1 || props.tagStart !== NO_RANGE$1) {
            restoreState(state, beforeKey);
            return false;
          }
          return true;
        }
      } else if (detected) throwError(state, "can not read a block mapping entry; a multiline key may not be an implicit key");
      else {
        if (props.anchorStart !== NO_RANGE$1 || props.tagStart !== NO_RANGE$1) {
          restoreState(state, beforeKey);
          return false;
        }
        return true;
      }
    }
    if (parseNode(state, nodeIndent, CONTEXT_BLOCK_OUT, true, pendingExplicitKey)) pendingExplicitKey = false;
    if (!atExplicitKey) {
      if (pendingExplicitKey) {
        addEmptyScalarEvent(state);
        pendingExplicitKey = false;
      }
    }
    skipSeparationSpace(state, true);
    ch = state.input.charCodeAt(state.position);
    if ((state.line === entryLine || state.lineIndent > nodeIndent) && ch !== 0) throwError(state, "bad indentation of a mapping entry");
    else if (state.lineIndent < nodeIndent) break;
  }
  if (!detected) return false;
  if (atExplicitKey) addEmptyScalarEvent(state);
  if (mappingOpened) addPopEvent(state);
  return true;
}
function parseNode(state, parentIndent, nodeContext, allowToSeek, allowCompact, allowPropertyMapping = true) {
  if (state.depth >= state.maxDepth) throwError(state, `nesting exceeded maxDepth (${state.maxDepth})`);
  state.depth++;
  let indentStatus = 1;
  let atNewLine = false;
  let hasContent = false;
  let propertyStart = null;
  const props = emptyProperties();
  let allowBlockScalars = nodeContext === CONTEXT_BLOCK_OUT || nodeContext === CONTEXT_BLOCK_IN;
  let allowBlockCollections = allowBlockScalars;
  const allowBlockStyles = allowBlockScalars;
  if (allowToSeek && skipSeparationSpace(state, true)) {
    atNewLine = true;
    if (state.lineIndent > parentIndent) indentStatus = 1;
    else if (state.lineIndent === parentIndent) indentStatus = 0;
    else indentStatus = -1;
  }
  if (indentStatus === 1) while (true) {
    const ch = state.input.charCodeAt(state.position);
    const propertyState = snapshotState(state);
    if (atNewLine && indentStatus !== 1 && (ch === 33 || ch === 38)) break;
    if (atNewLine && allowBlockStyles && (props.tagStart !== NO_RANGE$1 || props.anchorStart !== NO_RANGE$1) && (ch === 33 || ch === 38)) {
      const fallbackState = snapshotState(state);
      const flowIndent = parentIndent + 1;
      if (readBlockMapping(state, state.position - state.lineStart, flowIndent, props) && state.events[fallbackState.eventsLength]?.type === EVENT_ID.MAPPING) {
        state.depth--;
        return true;
      }
      restoreState(state, fallbackState);
    }
    if (atNewLine && (ch === 33 && props.tagStart !== NO_RANGE$1 || ch === 38 && props.anchorStart !== NO_RANGE$1)) break;
    if (!readTagProperty(state, props, nodeContext === CONTEXT_FLOW_IN) && !readAnchorProperty(state, props)) break;
    if (propertyStart === null) propertyStart = propertyState;
    if (skipSeparationSpace(state, true)) {
      atNewLine = true;
      allowBlockCollections = allowBlockStyles;
      if (state.lineIndent > parentIndent) indentStatus = 1;
      else if (state.lineIndent === parentIndent) indentStatus = 0;
      else indentStatus = -1;
    } else allowBlockCollections = false;
  }
  if (allowBlockCollections) allowBlockCollections = atNewLine || allowCompact;
  if (indentStatus === 1 || nodeContext === CONTEXT_BLOCK_OUT) {
    const flowIndent = nodeContext === CONTEXT_FLOW_IN || nodeContext === CONTEXT_FLOW_OUT ? parentIndent : parentIndent + 1;
    const blockIndent = state.position - state.lineStart;
    if (indentStatus === 1) {
      if (allowBlockCollections && (readBlockSequence(state, blockIndent, props) || readBlockMapping(state, blockIndent, flowIndent, props)) || readFlowCollection(state, flowIndent, props)) hasContent = true;
      else {
        const ch = state.input.charCodeAt(state.position);
        if (propertyStart !== null && allowPropertyMapping && allowBlockStyles && !allowBlockCollections && ch !== 124 && ch !== 62) {
          const fallbackState = snapshotState(state);
          const propertyIndent = propertyStart.position - propertyStart.lineStart;
          restoreState(state, propertyStart);
          if (readBlockMapping(state, propertyIndent, flowIndent, emptyProperties()) && state.events[fallbackState.eventsLength]?.type === EVENT_ID.MAPPING) hasContent = true;
          else restoreState(state, fallbackState);
        }
        if (!hasContent && (allowBlockScalars && readBlockScalar(state, flowIndent, props) || readSingleQuotedScalar(state, flowIndent, props) || readDoubleQuotedScalar(state, flowIndent, props) || readAlias(state, props) || readPlainScalar(state, flowIndent, nodeContext, props))) hasContent = true;
      }
    } else if (indentStatus === 0) hasContent = allowBlockCollections && readBlockSequence(state, blockIndent, props);
  }
  allowBlockScalars = allowBlockScalars && !hasContent;
  if (!hasContent && (props.anchorStart !== NO_RANGE$1 || props.tagStart !== NO_RANGE$1 || allowBlockScalars)) {
    addScalarEvent(state, NO_RANGE$1, NO_RANGE$1, props.anchorStart, props.anchorEnd, props.tagStart, props.tagEnd, SCALAR_STYLE.PLAIN);
    hasContent = true;
  }
  state.depth--;
  return hasContent || props.anchorStart !== NO_RANGE$1 || props.tagStart !== NO_RANGE$1;
}
function readDirective(state) {
  if (state.lineIndent > 0 || state.input.charCodeAt(state.position) !== 37) return false;
  state.position++;
  const nameStart = state.position;
  while (state.input.charCodeAt(state.position) !== 0 && !isWsOrEol(state.input.charCodeAt(state.position))) state.position++;
  const name = state.input.slice(nameStart, state.position);
  const args = [];
  if (name.length === 0) throwError(state, "directive name must not be less than one character in length");
  while (state.input.charCodeAt(state.position) !== 0 && !isEol(state.input.charCodeAt(state.position))) {
    while (isWhiteSpace(state.input.charCodeAt(state.position))) state.position++;
    if (state.input.charCodeAt(state.position) === 35 || isEol(state.input.charCodeAt(state.position)) || state.input.charCodeAt(state.position) === 0) break;
    const start = state.position;
    while (state.input.charCodeAt(state.position) !== 0 && !isWsOrEol(state.input.charCodeAt(state.position))) state.position++;
    args.push(state.input.slice(start, state.position));
  }
  if (isEol(state.input.charCodeAt(state.position))) consumeLineBreak(state);
  if (name === "YAML") {
    if (state.directives.some((directive) => directive.kind === "yaml")) throwError(state, "duplication of %YAML directive");
    if (args.length !== 1) throwError(state, "YAML directive accepts exactly one argument");
    const match = /^([0-9]+)\.([0-9]+)$/.exec(args[0]);
    if (match === null) throwError(state, "ill-formed argument of the YAML directive");
    if (parseInt(match[1], 10) !== 1) throwError(state, "unacceptable YAML version of the document");
    state.directives.push({
      kind: "yaml",
      version: args[0]
    });
  } else if (name === "TAG") {
    if (args.length !== 2) throwError(state, "TAG directive accepts exactly two arguments");
    const [handle, prefix] = args;
    if (!PATTERN_TAG_HANDLE.test(handle)) throwError(state, "ill-formed tag handle (first argument) of the TAG directive");
    if (HAS_OWN.call(state.tagHandlers, handle)) throwError(state, `there is a previously declared suffix for "${handle}" tag handle`);
    if (!PATTERN_TAG_PREFIX.test(prefix)) throwError(state, "ill-formed tag prefix (second argument) of the TAG directive");
    state.tagHandlers[handle] = prefix;
    state.directives.push({
      kind: "tag",
      handle,
      prefix
    });
  }
  return true;
}
function readDocument(state) {
  state.directives = [];
  state.tagHandlers = /* @__PURE__ */ Object.create(null);
  let hasDirectives = false;
  skipSeparationSpace(state, true);
  while (readDirective(state)) {
    hasDirectives = true;
    skipSeparationSpace(state, true);
  }
  let explicitStart = false;
  let explicitEnd = false;
  let allowCompact = true;
  if (state.lineIndent === 0 && state.input.charCodeAt(state.position) === 45 && state.input.charCodeAt(state.position + 1) === 45 && state.input.charCodeAt(state.position + 2) === 45 && isWsOrEolOrEnd(state.input.charCodeAt(state.position + 3))) {
    explicitStart = true;
    const markerLine = state.line;
    state.position += 3;
    skipSeparationSpace(state, true);
    allowCompact = state.line > markerLine;
  } else if (hasDirectives) throwError(state, "directives end mark is expected");
  const documentEventIndex = state.events.length;
  if (!explicitStart && state.position === state.lineStart && state.input.charCodeAt(state.position) === 46 && testDocumentSeparator(state)) {
    state.position += 3;
    skipSeparationSpace(state, true);
    return;
  }
  addDocumentEvent(state, explicitStart, false);
  if (!parseNode(state, state.lineIndent - 1, CONTEXT_BLOCK_OUT, false, allowCompact, allowCompact)) addEmptyScalarEvent(state);
  skipSeparationSpace(state, true);
  if (state.position === state.lineStart && testDocumentSeparator(state)) {
    explicitEnd = state.input.charCodeAt(state.position) === 46;
    if (explicitEnd) {
      const markerLine = state.line;
      state.position += 3;
      skipSeparationSpace(state, true);
      if (state.line === markerLine && state.position < state.length) throwError(state, "end of the stream or a document separator is expected");
    }
  }
  const documentEvent = state.events[documentEventIndex];
  if (documentEvent?.type === EVENT_ID.DOCUMENT) documentEvent.explicitEnd = explicitEnd;
  addPopEvent(state);
  if (!explicitEnd && state.position < state.length && !testDocumentBoundary(state)) throwError(state, "end of the stream or a document separator is expected");
}
function parseEvents(input, options) {
  const length = input.length;
  const state = {
    ...DEFAULT_PARSER_OPTIONS,
    ...options,
    input: `${input}\0`,
    length,
    position: 0,
    line: 0,
    lineStart: 0,
    lineIndent: 0,
    firstTabInLine: -1,
    depth: 0,
    directives: [],
    tagHandlers: /* @__PURE__ */ Object.create(null),
    events: []
  };
  const nullpos = input.indexOf("\0");
  if (nullpos !== -1) YAMLException.throwAt(input, nullpos, "null byte is not allowed in input", state.filename);
  while (state.position < state.length) {
    skipByteOrderMark(state);
    skipSeparationSpace(state, true);
    if (state.position >= state.length) break;
    const documentStart = state.position;
    readDocument(state);
    if (state.position === documentStart)
      throwError(state, "can not read a document");
  }
  return state.events;
}
var DEFAULT_LOAD_OPTIONS = {
  ...DEFAULT_PARSER_OPTIONS,
  ...DEFAULT_CONSTRUCTOR_OPTIONS
};
function loadDocuments(input, options = {}) {
  const opts = {
    ...DEFAULT_LOAD_OPTIONS,
    ...options
  };
  const source = String(input);
  const PARSER_OPT_KEYS = Object.keys(DEFAULT_PARSER_OPTIONS);
  const CONSTRUCTOR_OPT_KEYS = Object.keys(DEFAULT_CONSTRUCTOR_OPTIONS);
  return constructFromEvents(parseEvents(source, pick(opts, PARSER_OPT_KEYS)), {
    ...pick(opts, CONSTRUCTOR_OPT_KEYS),
    source
  });
}
function load(input, options) {
  const documents = loadDocuments(input, options);
  if (documents.length === 0) throw new YAMLException("expected a document, but the input is empty");
  if (documents.length === 1) return documents[0];
  throw new YAMLException("expected a single document in the stream, but found more");
}
var INVALID = Symbol("INVALID");
var VISIT_BREAK = Symbol("visit:break");
var VISIT_SKIP = Symbol("visit:skip");
function hasBit(mask, bit) {
  return (mask & 1 << bit) !== 0;
}
var DEFAULT_SCALAR_STYLE_RULES = {
  applyQuoteFlowKeysOption,
  doubleQuoteForInvisibles,
  doubleQuoteWhitespaceOnly,
  applyForceQuotesOption,
  tryLongOrMultilineAsBlock,
  quoteInvalidPlain,
  fallbackToDoubleQuoted
};
function _preferredQuotedStyle(layout) {
  if (layout.presenterOptions.quoteStyle === "single" && hasBit(layout.allowedStylesMask, SCALAR_STYLE.SINGLE_QUOTED)) return SCALAR_STYLE.SINGLE_QUOTED;
  return SCALAR_STYLE.DOUBLE_QUOTED;
}
function applyQuoteFlowKeysOption(layout) {
  if (!layout.presenterOptions.quoteFlowKeys) return;
  if (!layout.isKey || !layout.flowOnly || layout.style !== SCALAR_STYLE.PLAIN) return;
  layout.style = SCALAR_STYLE.DOUBLE_QUOTED;
}
function doubleQuoteForInvisibles(layout) {
  if (layout.style === SCALAR_STYLE.PLAIN && /[\t\x7F-\xA0\u2028\u2029\uFEFF\uFFFE\uFFFF]/.test(layout.node.value)) layout.style = SCALAR_STYLE.DOUBLE_QUOTED;
}
function doubleQuoteWhitespaceOnly(layout) {
  if (layout.style === SCALAR_STYLE.PLAIN && /^\s+$/.test(layout.node.value)) layout.style = SCALAR_STYLE.DOUBLE_QUOTED;
}
function applyForceQuotesOption(layout) {
  if (!layout.presenterOptions.forceQuotes) return;
  if (layout.isKey || layout.style !== SCALAR_STYLE.PLAIN) return;
  if (layout.node.tag !== layout.presenterOptions.schema.defaultScalarTag.tagName) return;
  layout.style = layout.node.value.includes("\n") ? SCALAR_STYLE.DOUBLE_QUOTED : _preferredQuotedStyle(layout);
}
function tryLongOrMultilineAsBlock(layout) {
  if (layout.style !== SCALAR_STYLE.PLAIN || layout.isKey) return;
  const value = layout.node.value;
  const multiline = value.indexOf("\n") !== -1;
  if (!hasBit(layout.allowedStylesMask, SCALAR_STYLE.LITERAL_BLOCK)) {
    if (multiline) layout.style = SCALAR_STYLE.DOUBLE_QUOTED;
    return;
  }
  const w = layout.presenterOptions.lineWidth;
  if (w === -1) {
    if (multiline) layout.style = SCALAR_STYLE.LITERAL_BLOCK;
    return;
  }
  const availableWidth = Math.max(Math.min(w, 40), w - layout.shiftOfContent);
  let position = 0;
  let shouldFold = false;
  while (position <= value.length) {
    let lineEnd = value.length;
    const nextLineBreak = value.indexOf("\n", position);
    if (nextLineBreak !== -1) lineEnd = nextLineBreak;
    const line = value.slice(position, lineEnd);
    if (line.length > availableWidth && line[0] !== " " && / [^ \t]/.test(line)) shouldFold = true;
    if (nextLineBreak === -1) break;
    position = nextLineBreak + 1;
  }
  if (shouldFold) layout.style = SCALAR_STYLE.FOLDED_BLOCK;
  else if (multiline) layout.style = SCALAR_STYLE.LITERAL_BLOCK;
}
function quoteInvalidPlain(layout) {
  if (layout.style === SCALAR_STYLE.PLAIN && !hasBit(layout.allowedStylesMask, SCALAR_STYLE.PLAIN)) layout.style = _preferredQuotedStyle(layout);
}
function fallbackToDoubleQuoted(layout) {
  if (!hasBit(layout.allowedStylesMask, layout.style)) layout.style = SCALAR_STYLE.DOUBLE_QUOTED;
}
var SRC_C_PRINTABLE = "[\\x09\\x0A\\x0D\\x20-\\x7E\\x85\\xA0-\\uD7FF\\uE000-\\uFFFD\\u{10000}-\\u{10FFFF}]";
var SRC_B_CHAR = "[\\n\\r]";
var SRC_C_BYTE_ORDER_MARK = "\\uFEFF";
var SRC_S_WHITE = "[ \\t]";
var SRC_NB_CHAR = `(?:(?!(?:${SRC_B_CHAR}|${SRC_C_BYTE_ORDER_MARK}))${SRC_C_PRINTABLE})`;
var SRC_NS_CHAR = `(?:(?!${SRC_S_WHITE})${SRC_NB_CHAR})`;
var SRC_NB_JSON = "[\\x09\\x20-\\uD7FF\\uE000-\\uFFFF\\u{10000}-\\u{10FFFF}]";
var SRC_C_INDICATOR = "[-?:,\\[\\]{}#&*!|>'\"%@`]";
var SRC_C_FLOW_INDICATOR = "[,\\[\\]{}]";
var SRC_NS_PLAIN_SAFE_FLOW_OUT = SRC_NS_CHAR;
var SRC_NS_PLAIN_SAFE_FLOW_IN = `(?:(?!${SRC_C_FLOW_INDICATOR})${SRC_NS_CHAR})`;
var SRC_NS_PLAIN_FIRST_FLOW_OUT = `(?:(?:(?!${SRC_C_INDICATOR})${SRC_NS_CHAR})|[?:-](?=${SRC_NS_PLAIN_SAFE_FLOW_OUT}))`;
var SRC_NS_PLAIN_FIRST_FLOW_IN = `(?:(?:(?!${SRC_C_INDICATOR})${SRC_NS_CHAR})|[?:-](?=${SRC_NS_PLAIN_SAFE_FLOW_IN}))`;
var SRC_NS_PLAIN_CHAR_FLOW_OUT = `(?:(?:(?![:#])${SRC_NS_PLAIN_SAFE_FLOW_OUT})|:(?=${SRC_NS_PLAIN_SAFE_FLOW_OUT}))#*`;
var SRC_NS_PLAIN_CHAR_FLOW_IN = `(?:(?:(?![:#])${SRC_NS_PLAIN_SAFE_FLOW_IN})|:(?=${SRC_NS_PLAIN_SAFE_FLOW_IN}))#*`;
var SRC_NB_NS_PLAIN_IN_LINE_FLOW_OUT = `(?:${SRC_S_WHITE}*${SRC_NS_PLAIN_CHAR_FLOW_OUT})*`;
var SRC_NB_NS_PLAIN_IN_LINE_FLOW_IN = `(?:${SRC_S_WHITE}*${SRC_NS_PLAIN_CHAR_FLOW_IN})*`;
var SRC_NS_PLAIN_ONE_LINE_FLOW_OUT = `${SRC_NS_PLAIN_FIRST_FLOW_OUT}#*${SRC_NB_NS_PLAIN_IN_LINE_FLOW_OUT}`;
var SRC_NS_PLAIN_ONE_LINE_FLOW_IN = `${SRC_NS_PLAIN_FIRST_FLOW_IN}#*${SRC_NB_NS_PLAIN_IN_LINE_FLOW_IN}`;
var SRC_NS_PLAIN_ONE_LINE_BLOCK_KEY = SRC_NS_PLAIN_ONE_LINE_FLOW_OUT;
var SRC_NS_PLAIN_ONE_LINE_FLOW_KEY = SRC_NS_PLAIN_ONE_LINE_FLOW_IN;
var SRC_S_NS_PLAIN_NEXT_LINE_FLOW_OUT = `\\n+${SRC_NS_PLAIN_CHAR_FLOW_OUT}${SRC_NB_NS_PLAIN_IN_LINE_FLOW_OUT}`;
var SRC_S_NS_PLAIN_NEXT_LINE_FLOW_IN = `\\n+${SRC_NS_PLAIN_CHAR_FLOW_IN}${SRC_NB_NS_PLAIN_IN_LINE_FLOW_IN}`;
var SRC_NS_PLAIN_MULTI_LINE_FLOW_OUT = `${SRC_NS_PLAIN_ONE_LINE_FLOW_OUT}(?:${SRC_S_NS_PLAIN_NEXT_LINE_FLOW_OUT})*`;
var SRC_NS_PLAIN_MULTI_LINE_FLOW_IN = `${SRC_NS_PLAIN_ONE_LINE_FLOW_IN}(?:${SRC_S_NS_PLAIN_NEXT_LINE_FLOW_IN})*`;
var NS_PLAIN_FLOW_OUT = new RegExp(`^(?:${SRC_NS_PLAIN_MULTI_LINE_FLOW_OUT})$`, "u");
var NS_PLAIN_FLOW_IN = new RegExp(`^(?:${SRC_NS_PLAIN_MULTI_LINE_FLOW_IN})$`, "u");
var NS_PLAIN_BLOCK_KEY = new RegExp(`^(?:${SRC_NS_PLAIN_ONE_LINE_BLOCK_KEY})$`, "u");
var NS_PLAIN_FLOW_KEY = new RegExp(`^(?:${SRC_NS_PLAIN_ONE_LINE_FLOW_KEY})$`, "u");
var NB_SINGLE_ONE_LINE = new RegExp(`^(?:${SRC_NB_JSON})*$`, "u");
var NB_SINGLE_MULTI_LINE = new RegExp(`^(?:${SRC_NB_JSON}|\\n)*$`, "u");
var BLOCK_SCALAR_CONTENT = new RegExp(`^(?:${SRC_NB_CHAR}|\\n)*$`, "u");
var DEFAULT_PRESENTER_OPTIONS = {
  indent: 2,
  seqNoIndent: false,
  seqInlineFirst: true,
  lineWidth: 80,
  flowBracketPadding: false,
  flowSkipCommaSpace: false,
  flowSkipColonSpace: false,
  quoteFlowKeys: false,
  quoteStyle: "single",
  forceQuotes: false,
  scalarStyleRules: Object.keys(DEFAULT_SCALAR_STYLE_RULES).map((name) => Reflect.get(DEFAULT_SCALAR_STYLE_RULES, name)),
  tagBeforeAnchor: false
};
var DEFAULT_DUMP_OPTIONS = {
  ...DEFAULT_PRESENTER_OPTIONS,
  schema: DUMP_SCHEMA,
  skipInvalid: false,
  noRefs: false,
  flowLevel: -1,
  sortKeys: false,
  transform: () => {
  }
};
var EVENT_DOCUMENT = EVENT_ID.DOCUMENT;
var EVENT_SEQUENCE = EVENT_ID.SEQUENCE;
var EVENT_MAPPING = EVENT_ID.MAPPING;
var EVENT_SCALAR = EVENT_ID.SCALAR;
var EVENT_ALIAS = EVENT_ID.ALIAS;
var EVENT_POP = EVENT_ID.POP;
var SCALAR_STYLE_PLAIN = SCALAR_STYLE.PLAIN;
var SCALAR_STYLE_SINGLE_QUOTED = SCALAR_STYLE.SINGLE_QUOTED;
var SCALAR_STYLE_DOUBLE_QUOTED = SCALAR_STYLE.DOUBLE_QUOTED;
var SCALAR_STYLE_LITERAL_BLOCK = SCALAR_STYLE.LITERAL_BLOCK;
var SCALAR_STYLE_FOLDED_BLOCK = SCALAR_STYLE.FOLDED_BLOCK;
var COLLECTION_STYLE_BLOCK = COLLECTION_STYLE.BLOCK;
var COLLECTION_STYLE_FLOW = COLLECTION_STYLE.FLOW;
var CHOMPING_CLIP = CHOMPING_MODE.CLIP;
var CHOMPING_STRIP = CHOMPING_MODE.STRIP;
var CHOMPING_KEEP = CHOMPING_MODE.KEEP;

// src/core/mvu-data.ts
function readableMvuData(data) {
  return readValue(data);
}
function readValue(value) {
  if (!value || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    let clean2;
    for (const [index, item] of value.entries()) {
      if (item === "$__META_EXTENSIBLE__$" || item?.$arrayMeta === true && Object.hasOwn(item, "$meta")) {
        clean2 ??= value.slice(0, index);
        continue;
      }
      const child = readValue(item);
      if (child !== item) clean2 ??= value.slice(0, index);
      clean2?.push(child);
    }
    return clean2 ?? value;
  }
  const record = value;
  let clean;
  for (const [key, item] of Object.entries(record)) {
    if (key === "$meta") {
      clean ??= { ...record };
      delete clean.$meta;
    } else {
      const child = readValue(item);
      if (child !== item) {
        clean ??= { ...record };
        clean[key] = child;
      }
    }
  }
  return clean ?? value;
}

// src/core/mvu-engine.ts
var UNSAFE_MERGE_KEYS = /* @__PURE__ */ new Set(["__proto__", "constructor", "prototype"]);
function cloneDeep(value) {
  if (value === null || value === void 0 || typeof value !== "object") {
    return value;
  }
  return JSON.parse(JSON.stringify(value));
}
function sanitizeJsonc(raw) {
  let out = "";
  let inString = false;
  let escaped = false;
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      i += 1;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < raw.length && raw[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) i += 1;
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out.replace(/,\s*([}\]])/g, "$1");
}
function tryParseJsonObject(raw) {
  const attempts = [raw, sanitizeJsonc(raw)];
  for (const candidate of attempts) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed;
      }
    } catch {
      if (candidate.trimStart().startsWith("{")) {
        const match = candidate.match(/\{[\s\S]*\}/);
        if (match) {
          try {
            const parsed = JSON.parse(match[0]);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              return parsed;
            }
          } catch {
          }
        }
      }
    }
  }
  return null;
}
function deepMergeObjects(target, source) {
  for (const [k, v] of Object.entries(source)) {
    if (UNSAFE_MERGE_KEYS.has(k)) continue;
    const existing = target[k];
    if (v && typeof v === "object" && !Array.isArray(v) && existing && typeof existing === "object" && !Array.isArray(existing)) {
      deepMergeObjects(existing, v);
    } else {
      target[k] = v;
    }
  }
  return target;
}
function tryParseYamlObject(raw) {
  try {
    const parsed = load(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}
function isInitVarEntry(comment, keys) {
  const c = (comment || "").trim().toLowerCase();
  if (c === "initvar" || c.includes("[initvar]")) return true;
  return keys.some((k) => {
    const lk = k.trim().toLowerCase();
    return lk === "initvar" || lk.includes("[initvar]");
  });
}
function extractInitVarFromLorebooks(lorebooks, userName = "User", charName) {
  const merged = {};
  let foundAny = false;
  for (const book of lorebooks) {
    const matched = book.entries.filter((entry) => isInitVarEntry(entry.comment, entry.keys)).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    for (const entry of matched) {
      let raw = entry.content.trim().replace(/^```(?:jsonc?|yaml)?\s*/i, "").replace(/\s*```$/i, "").replace(/<user>/gi, userName).replace(/\{\{user\}\}/gi, userName);
      if (charName) {
        raw = raw.replace(/<char>/gi, charName).replace(/\{\{char\}\}/gi, charName);
      }
      const parsed = tryParseJsonObject(raw) ?? tryParseYamlObject(raw);
      if (parsed) {
        deepMergeObjects(merged, parsed);
        foundAny = true;
      }
    }
  }
  return foundAny ? readableMvuData(merged) : null;
}
function mergeInitVarDefaults(baseInit, current) {
  const merged = cloneDeep(baseInit);
  deepMergeObjects(merged, current);
  return merged;
}

// src/core/helper-scripts.ts
function withHelperScriptIds(scripts) {
  const reserved = new Set(scripts.map((script) => script.id));
  const used = /* @__PURE__ */ new Set();
  return scripts.map((script, index) => {
    const base = script.id || `script-${index}`;
    let id = base;
    let suffix = 2;
    while (used.has(id) || id !== script.id && reserved.has(id)) id = `${base}#${suffix++}`;
    used.add(id);
    return { ...script, id };
  });
}

// src/ui/st-context.ts
var IFRAME_EVENT_TYPES = {
  MESSAGE_IFRAME_RENDER_STARTED: "message_iframe_render_started",
  MESSAGE_IFRAME_RENDER_ENDED: "message_iframe_render_ended",
  GENERATION_REQUESTED: "js_generation_requested",
  GENERATION_STARTED: "js_generation_started",
  STREAM_TOKEN_RECEIVED_FULLY: "js_stream_token_received_fully",
  STREAM_TOKEN_RECEIVED_INCREMENTALLY: "js_stream_token_received_incrementally",
  REASONING_TOKEN_RECEIVED_FULLY: "js_reasoning_token_received_fully",
  REASONING_TOKEN_RECEIVED_INCREMENTALLY: "js_reasoning_token_received_incrementally",
  GENERATION_ENDED: "js_generation_ended"
};
var ST_EVENT_TYPES = {
  APP_READY: "app_ready",
  EXTRAS_CONNECTED: "extras_connected",
  MESSAGE_SWIPED: "message_swiped",
  MESSAGE_SENT: "message_sent",
  MESSAGE_RECEIVED: "message_received",
  MESSAGE_EDITED: "message_edited",
  MESSAGE_DELETED: "message_deleted",
  MESSAGE_UPDATED: "message_updated",
  MESSAGE_FILE_EMBEDDED: "message_file_embedded",
  MESSAGE_REASONING_EDITED: "message_reasoning_edited",
  MESSAGE_REASONING_DELETED: "message_reasoning_deleted",
  MESSAGE_SWIPE_DELETED: "message_swipe_deleted",
  MORE_MESSAGES_LOADED: "more_messages_loaded",
  IMPERSONATE_READY: "impersonate_ready",
  CHAT_CHANGED: "chat_id_changed",
  GENERATION_AFTER_COMMANDS: "GENERATION_AFTER_COMMANDS",
  GENERATION_STARTED: "generation_started",
  GENERATION_STOPPED: "generation_stopped",
  GENERATION_ENDED: "generation_ended",
  SD_PROMPT_PROCESSING: "sd_prompt_processing",
  EXTENSIONS_FIRST_LOAD: "extensions_first_load",
  EXTENSION_SETTINGS_LOADED: "extension_settings_loaded",
  SETTINGS_LOADED: "settings_loaded",
  SETTINGS_UPDATED: "settings_updated",
  MOVABLE_PANELS_RESET: "movable_panels_reset",
  SETTINGS_LOADED_BEFORE: "settings_loaded_before",
  SETTINGS_LOADED_AFTER: "settings_loaded_after",
  CHATCOMPLETION_SOURCE_CHANGED: "chatcompletion_source_changed",
  CHATCOMPLETION_MODEL_CHANGED: "chatcompletion_model_changed",
  OAI_PRESET_CHANGED_BEFORE: "oai_preset_changed_before",
  OAI_PRESET_CHANGED_AFTER: "oai_preset_changed_after",
  OAI_PRESET_EXPORT_READY: "oai_preset_export_ready",
  OAI_PRESET_IMPORT_READY: "oai_preset_import_ready",
  WORLDINFO_SETTINGS_UPDATED: "worldinfo_settings_updated",
  WORLDINFO_UPDATED: "worldinfo_updated",
  CHARACTER_EDITOR_OPENED: "character_editor_opened",
  CHARACTER_EDITED: "character_edited",
  CHARACTER_PAGE_LOADED: "character_page_loaded",
  USER_MESSAGE_RENDERED: "user_message_rendered",
  CHARACTER_MESSAGE_RENDERED: "character_message_rendered",
  FORCE_SET_BACKGROUND: "force_set_background",
  CHAT_DELETED: "chat_deleted",
  CHAT_CREATED: "chat_created",
  GENERATE_BEFORE_COMBINE_PROMPTS: "generate_before_combine_prompts",
  GENERATE_AFTER_COMBINE_PROMPTS: "generate_after_combine_prompts",
  GENERATE_AFTER_DATA: "generate_after_data",
  WORLD_INFO_ACTIVATED: "world_info_activated",
  TEXT_COMPLETION_SETTINGS_READY: "text_completion_settings_ready",
  CHAT_COMPLETION_SETTINGS_READY: "chat_completion_settings_ready",
  CHAT_COMPLETION_PROMPT_READY: "chat_completion_prompt_ready",
  CHARACTER_FIRST_MESSAGE_SELECTED: "character_first_message_selected",
  CHARACTER_DELETED: "characterDeleted",
  CHARACTER_DUPLICATED: "character_duplicated",
  CHARACTER_RENAMED: "character_renamed",
  CHARACTER_RENAMED_IN_PAST_CHAT: "character_renamed_in_past_chat",
  SMOOTH_STREAM_TOKEN_RECEIVED: "stream_token_received",
  STREAM_TOKEN_RECEIVED: "stream_token_received",
  STREAM_REASONING_DONE: "stream_reasoning_done",
  FILE_ATTACHMENT_DELETED: "file_attachment_deleted",
  WORLDINFO_FORCE_ACTIVATE: "worldinfo_force_activate",
  OPEN_CHARACTER_LIBRARY: "open_character_library",
  ONLINE_STATUS_CHANGED: "online_status_changed",
  IMAGE_SWIPED: "image_swiped",
  CONNECTION_PROFILE_LOADED: "connection_profile_loaded",
  CONNECTION_PROFILE_CREATED: "connection_profile_created",
  CONNECTION_PROFILE_DELETED: "connection_profile_deleted",
  CONNECTION_PROFILE_UPDATED: "connection_profile_updated",
  TOOL_CALLS_PERFORMED: "tool_calls_performed",
  TOOL_CALLS_RENDERED: "tool_calls_rendered",
  CHARACTER_MANAGEMENT_DROPDOWN: "charManagementDropdown",
  SECRET_WRITTEN: "secret_written",
  SECRET_DELETED: "secret_deleted",
  SECRET_ROTATED: "secret_rotated",
  SECRET_EDITED: "secret_edited",
  PRESET_CHANGED: "preset_changed",
  PRESET_DELETED: "preset_deleted",
  PRESET_RENAMED: "preset_renamed",
  PRESET_RENAMED_BEFORE: "preset_renamed_before",
  MAIN_API_CHANGED: "main_api_changed",
  WORLDINFO_ENTRIES_LOADED: "worldinfo_entries_loaded",
  WORLDINFO_SCAN_DONE: "worldinfo_scan_done",
  MEDIA_ATTACHMENT_DELETED: "media_attachment_deleted"
};

// src/ui/sandbox-api-proxy.ts
function createChatApiFetch(nativeFetch, proxy, baseUrl) {
  return async function(input, init) {
    const request = typeof input === "object" && "url" in input ? input : void 0;
    const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
    if (method !== "POST" && method !== "GET") return nativeFetch(input, init);
    const raw = request?.url ?? String(input);
    let localPath;
    let external;
    try {
      const base = new URL(baseUrl);
      const url = new URL(raw, base);
      if (url.protocol === base.protocol && url.host === base.host) localPath = url.pathname;
      else if (url.protocol === "https:" || url.protocol === "http:") external = url;
    } catch {
      if (raw.startsWith("/") && !raw.startsWith("//")) localPath = raw.split(/[?#]/, 1)[0];
    }
    let mode;
    if (external) {
      if (method === "GET" && /\/models\/?$/.test(external.pathname)) mode = "status";
      if (method === "POST" && /\/chat\/completions\/?$/.test(external.pathname)) mode = "generate";
    } else if (method === "POST") {
      if (localPath === "/api/backends/chat-completions/status") mode = "status";
      if (localPath === "/api/backends/chat-completions/generate") mode = "generate";
    }
    if (!mode) return nativeFetch(input, init);
    const signal = init?.signal ?? request?.signal;
    signal?.throwIfAborted();
    let body;
    try {
      body = init?.body != null ? await new Response(init.body).json() : request?.body ? await request.clone().json() : {};
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
    } catch {
      signal?.throwIfAborted();
      return Response.json({ error: { message: "\u8BF7\u6C42\u4F53\u5FC5\u987B\u662F JSON \u5BF9\u8C61" } }, { status: 400 });
    }
    let payload = body;
    if (external) {
      if (external.username || external.password) {
        return Response.json({ error: { message: "\u6A21\u578B URL \u4E0D\u80FD\u5305\u542B\u8D26\u53F7\u6216\u5BC6\u7801" } }, { status: 400 });
      }
      external.hash = "";
      const authorization = new Headers(init?.headers ?? request?.headers).get("Authorization");
      const bearer = /^Bearer\s+([^\s]+)$/i.exec(authorization ?? "")?.[1];
      payload = { custom_url: external.href };
      if (bearer) payload.proxy_password = bearer;
      if (mode === "generate") {
        const { model, messages, stream, ...parameters } = body;
        for (const field of ["custom_url", "reverse_proxy", "proxy_password", "custom_include_headers", "custom_include_body"]) {
          delete parameters[field];
        }
        Object.assign(payload, { model, messages, stream, custom_include_body: parameters });
      }
    }
    const result = await proxy(mode, payload, signal);
    const headers = new Headers(result.headers);
    headers.set("Content-Type", "application/json");
    const status = result.status;
    if ([204, 205, 304].includes(status)) return new Response(null, { status, headers });
    if (mode === "generate" && body.stream === true && status >= 200 && status < 300) {
      const completion = result.body;
      const choices = completion?.choices?.length ? completion.choices : completion?.text ? [{ text: completion.text }] : [];
      const deltas = choices.map((choice, index) => {
        const delta = { ...choice.message, content: choice.message?.content ?? choice.text };
        if (Array.isArray(delta.content)) delta.content = delta.content.map((part) => part.text ?? "").join("");
        if (delta.tool_calls) delta.tool_calls = delta.tool_calls.map((call, i) => ({ index: i, ...call }));
        return { index: choice.index ?? index, finish_reason: choice.finish_reason ?? null, delta };
      });
      if (!deltas.some(({ delta }) => delta.content || delta.tool_calls?.length || delta.function_call || delta.reasoning || delta.reasoning_content || delta.refusal)) {
        return Response.json({ error: { message: completion?.error?.message || "\u63A5\u53E3\u8FD4\u56DE\u4E86\u7A7A\u7684\u8865\u5168\u7ED3\u679C" } }, { status: 422, headers });
      }
      const chunk = {
        id: completion?.id,
        object: "chat.completion.chunk",
        model: completion?.model,
        created: completion?.created,
        usage: completion?.usage,
        choices: deltas
      };
      headers.set("Content-Type", "text/event-stream");
      return new Response(`data: ${JSON.stringify(chunk)}

data: [DONE]

`, { status, headers });
    }
    return new Response(JSON.stringify(result.body), { status, headers });
  };
}

// src/ui/export-bridge.ts
function buildSandboxExportBridgeScript() {
  return `(function(){
    const blobs = new Map();
    const recent = new WeakMap();
    const textMimeRe = /^(?:text\\/|application\\/(?:json|xml|javascript|ecmascript|x-yaml|yaml|csv|markdown)|image\\/svg\\+xml)/i;
    const textExtRe = /\\.(?:json|txt|md|yaml|yml|csv|html|css|js|xml|svg)$/i;
    function toBase64(buf){
      const bytes = new Uint8Array(buf);
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      return btoa(bin);
    }
    async function emitBlob(blob, filename){
      const mimeType = blob.type || '';
      if (!mimeType || textMimeRe.test(mimeType) || textExtRe.test(filename)) {
        const content = await blob.text();
        window.parent.postMessage({ widgetId: WID, type: 'tavern:exportFile', filename, content, encoding: 'utf8', mimeType }, '*');
      } else {
        const content = toBase64(await blob.arrayBuffer());
        window.parent.postMessage({ widgetId: WID, type: 'tavern:exportFile', filename, content, encoding: 'base64', mimeType }, '*');
      }
    }
    const origCreate = window.URL && window.URL.createObjectURL ? window.URL.createObjectURL.bind(window.URL) : null;
    const origRevoke = window.URL && window.URL.revokeObjectURL ? window.URL.revokeObjectURL.bind(window.URL) : null;
    if (origCreate && origRevoke) {
      window.URL.createObjectURL = function(obj){
        const url = origCreate(obj);
        if (typeof Blob !== 'undefined' && obj instanceof Blob) blobs.set(url, obj);
        return url;
      };
      window.URL.revokeObjectURL = function(url){
        setTimeout(function(){ blobs.delete(url); }, 5000);
        return origRevoke(url);
      };
    }
    function capture(anchor){
      if (!anchor || !anchor.hasAttribute || !anchor.hasAttribute('download')) return;
      const href = anchor.getAttribute('href') || anchor.href || '';
      if (!href || (!href.startsWith('blob:') && !href.startsWith('data:'))) return;
      const now = Date.now();
      if (now - (recent.get(anchor) || 0) < 250) return;
      recent.set(anchor, now);
      const filename = String(anchor.getAttribute('download') || anchor.download || 'export.json').trim() || 'export.json';
      if (href.startsWith('data:')) {
        const m = /^data:([^;,]*)(;base64)?,([\\s\\S]*)$/i.exec(href);
        if (!m) return;
        const mimeType = m[1] || '';
        const encoding = m[2] ? 'base64' : 'utf8';
        let content = m[3] || '';
        if (!m[2]) { try { content = decodeURIComponent(content); } catch {} }
        window.parent.postMessage({ widgetId: WID, type: 'tavern:exportFile', filename, content, encoding, mimeType }, '*');
        return;
      }
      const blob = blobs.get(href);
      if (blob) { emitBlob(blob, filename).catch(function(){}); return; }
      if (typeof window.fetch === 'function') {
        window.fetch(href).then(function(r){ return r.blob(); }).then(function(b){ return emitBlob(b, filename); }).catch(function(){});
      }
    }
    if (window.HTMLAnchorElement && window.HTMLAnchorElement.prototype && window.HTMLAnchorElement.prototype.click) {
      const origClick = window.HTMLAnchorElement.prototype.click;
      window.HTMLAnchorElement.prototype.click = function(){
        capture(this);
        return origClick.call(this);
      };
    }
    document.addEventListener('click', function(evt){
      const t = evt && evt.target;
      const a = t && t.closest ? t.closest('a[download]') : null;
      if (a) capture(a);
    }, true);
  })();`;
}

// src/ui/sandbox-shim.ts
var licensedJQuery = "/*" + LICENSE_default + "*/\n" + import_jquery_min.default;
function installComposerValHookOnJQuery(jquery) {
  if (!jquery || typeof jquery !== "function" || !jquery.valHooks || jquery.__tavernComposerValHookInstalled) {
    return;
  }
  const prevHook = jquery.valHooks.textarea;
  const prevSet = prevHook && typeof prevHook.set === "function" ? prevHook.set : null;
  jquery.valHooks.textarea = {
    ...prevHook,
    set(elem, value) {
      if (!elem || elem.id !== "send_textarea") {
        return prevSet ? prevSet.call(this, elem, value) : void 0;
      }
      const res = prevSet ? prevSet.call(this, elem, value) : void 0;
      if (res === void 0) {
        elem.value = value == null ? "" : String(value);
      }
      if (typeof elem.dispatchEvent === "function") {
        try {
          const EventCtor = elem.ownerDocument?.defaultView?.Event ?? Event;
          elem.dispatchEvent(new EventCtor("input", { bubbles: true }));
        } catch {
        }
      }
      return elem;
    }
  };
  Object.defineProperty(jquery, "__tavernComposerValHookInstalled", {
    value: true,
    configurable: true
  });
}
function ensureHostJQuery() {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  const host = window;
  if ("$" in host || "jQuery" in host) return;
  const script = document.createElement("script");
  script.textContent = licensedJQuery;
  document.head.appendChild(script);
  script.remove();
  const jquery = host.jQuery;
  if (typeof jquery === "function") {
    Object.defineProperty(jquery, "__tavernHostOwned", { value: true, configurable: true });
    installComposerValHookOnJQuery(jquery);
  }
}
function installPanelBridge(frame) {
  const host = window;
  const cleanup = [];
  if (!("$" in host) && !("jQuery" in host)) {
    const script = document.createElement("script");
    script.textContent = licensedJQuery;
    document.head.appendChild(script);
    script.remove();
    const jquery = host.jQuery;
    if (typeof jquery === "function") {
      installComposerValHookOnJQuery(jquery);
      cleanup.push(() => {
        jquery(window).off();
        jquery(document).off();
        jquery.noConflict(true);
        for (const key of ["$", "jQuery"]) if (host[key] === void 0) delete host[key];
      });
    }
  } else {
    const existing = host.jQuery;
    if (typeof existing === "function" && existing.__tavernHostOwned) {
      installComposerValHookOnJQuery(existing);
      cleanup.push(() => {
        existing(window).off();
        existing(document).off();
      });
    }
  }
  for (const name of [
    "Mvu",
    "z",
    "_",
    "YAML",
    "TavernHelper",
    "registerMvuSchema",
    "registerVariableSchema",
    "initializeGlobal",
    "waitGlobalInitialized",
    "errorCatched",
    "tavern_events",
    "iframe_events",
    "regex_placement",
    "toastr",
    "triggerSlash",
    "getVariables",
    "getAllVariables",
    "getVariable",
    "replaceVariables",
    "insertVariables",
    "insertOrAssignVariables",
    "deleteVariable",
    "updateVariablesWith",
    "getChatMessages",
    "setChatMessages",
    "createChatMessages",
    "deleteChatMessages",
    "rotateChatMessages",
    "getCurrentMessageId",
    "getLastMessageId",
    "substitudeMacros",
    "substituteMacros",
    "eventOn",
    "eventOnButton",
    "eventOnce",
    "eventEmit",
    "eventEmitAndWait",
    "eventMakeLast",
    "eventMakeFirst",
    "eventRemoveListener",
    "eventClearEvent",
    "eventClearListener",
    "eventClearAll",
    "injectPrompts",
    "uninjectPrompts",
    "generate",
    "generateRaw",
    "formatAsTavernRegexedString",
    "getWorldbookNames",
    "getCharWorldbookNames",
    "getCharLorebooks",
    "getCurrentCharPrimaryLorebook",
    "getLorebookSettings",
    "getTavernHelperVersion",
    "getTavernVersion",
    "registerMacroLike",
    "unregisterMacroLike",
    "getWorldbook",
    "replaceWorldbook",
    "updateWorldbookWith",
    "createWorldbookEntries",
    "deleteWorldbookEntries",
    "createWorldbook",
    "deleteWorldbook",
    "rebindCharWorldbooks",
    "createLorebook",
    "deleteLorebook",
    "setCurrentCharLorebooks",
    "isCharacterTavernRegexesEnabled",
    "getTavernRegexes",
    "replaceTavernRegexes",
    "updateTavernRegexesWith",
    "getPresetNames",
    "getLoadedPresetName",
    "getPreset",
    "replacePreset",
    "updatePresetWith",
    "createPreset",
    "createOrReplacePreset",
    "loadPreset",
    "deletePreset",
    "renamePreset",
    "getCurrentCharacterName",
    "getCharData"
  ]) {
    if (name in host) continue;
    const get = () => {
      const child = frame.contentWindow;
      return child?.[name] ?? child?.TavernHelper?.[name];
    };
    Object.defineProperty(host, name, { configurable: true, get });
    cleanup.push(() => {
      if (Object.getOwnPropertyDescriptor(host, name)?.get === get) delete host[name];
    });
  }
  return () => cleanup.forEach((dispose) => dispose());
}
function sandboxJQueryScript(opaque) {
  if (typeof window === "undefined") return "";
  if (opaque) {
    return "<script>" + licensedJQuery.replace(/<\/script(?=[\s/>])/gi, "<\\/script") + "</script>";
  }
  const host = window;
  host.__TAVERN_JQUERY_SOURCE__ = licensedJQuery;
  return `<script>(function(){
    const library = document.createElement('script');
    library.textContent = window.parent.__TAVERN_JQUERY_SOURCE__;
    document.head.appendChild(library);
    library.remove();
  })();</script>`;
}
function reloadSandboxDefaults(books, user, char, current) {
  const initialized = [];
  let defaults = {};
  for (const book of books) {
    const entries = book.entries.map((entry) => ({
      comment: entry.comment || entry.name || "",
      keys: entry.keys ?? entry.strategy?.keys ?? [],
      order: entry.order ?? 0,
      content: entry.content
    }));
    const parsed = extractInitVarFromLorebooks([{ entries }], user, char);
    if (!parsed) continue;
    const data = parsed.stat_data;
    const unwrapped = Object.keys(parsed).length === 1 && data && typeof data === "object" && !Array.isArray(data) ? data : parsed;
    defaults = mergeInitVarDefaults(defaults, unwrapped);
    initialized.push(book.name);
  }
  return { initialized, stat: mergeInitVarDefaults(defaults, current) };
}
var MAX_SCRIPT_MESSAGE_CHARS = 2e5;
function normalizeSandboxMessageOps(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw.slice(0, 50)) {
    if (!item || typeof item !== "object") continue;
    const op = item;
    if (op.kind === "edit" && Number.isInteger(op.message_id) && typeof op.message === "string") {
      out.push({ kind: "edit", message_id: op.message_id, message: op.message.slice(0, MAX_SCRIPT_MESSAGE_CHARS) });
    } else if (op.kind === "create" && typeof op.message === "string" && (op.role === "user" || op.role === "assistant" || op.role === "system")) {
      out.push({ kind: "create", role: op.role, message: op.message.slice(0, MAX_SCRIPT_MESSAGE_CHARS) });
    } else if (op.kind === "delete" && Array.isArray(op.message_ids)) {
      const ids = op.message_ids.filter((value) => Number.isInteger(value)).slice(0, 200);
      if (ids.length > 0) out.push({ kind: "delete", message_ids: ids });
    }
  }
  return out;
}
function replyToHelperControl(targetWindow, msg, handler) {
  const requestId = typeof msg.requestId === "string" ? msg.requestId : "";
  const widgetId = typeof msg.widgetId === "string" ? msg.widgetId : "";
  const op = typeof msg.op === "string" ? msg.op : null;
  const payload = msg.payload && typeof msg.payload === "object" && !Array.isArray(msg.payload) ? msg.payload : {};
  if (!requestId || !op || !targetWindow) return;
  const send = (res) => {
    try {
      targetWindow.postMessage(
        {
          widgetId,
          type: "tavern:helperControlResult",
          requestId,
          ok: res.ok,
          data: res.data,
          error: res.error
        },
        "*"
      );
    } catch {
    }
  };
  if (!handler) {
    send({ ok: false, error: `Host does not support helper control op: ${op}` });
    return;
  }
  void handler({ op, payload }).then(send, (err) => {
    send({ ok: false, error: err instanceof Error ? err.message : String(err) });
  });
}
function parseSlashCommandAction(rawCmd) {
  const trimmed = String(rawCmd || "").trim();
  if (!trimmed) return null;
  const parts = trimmed.split(/\|\|/).map((p) => p.trim()).filter(Boolean);
  for (const part of parts) {
    if (/^\/trigger\b/i.test(part)) continue;
    const swipesGoMatch = part.match(/^\/swipes-go\s+(\d+)$/i);
    if (swipesGoMatch?.[1]) {
      const idx = Math.max(0, Number(swipesGoMatch[1]) - 1);
      return { action: "selectGreeting", text: "", index: idx };
    }
    const setInputMatch = part.match(/^\/setinput\s+([\s\S]+)$/i);
    if (setInputMatch?.[1]?.trim()) {
      return { action: "setInput", text: setInputMatch[1].trim() };
    }
    const sendMatch = part.match(/^\/send\s+([\s\S]+)$/i);
    if (sendMatch?.[1]?.trim()) {
      return { action: "send", text: sendMatch[1].trim() };
    }
    const sendAsMatch = part.match(/^\/sendas\s+(?:name=(?:"[^"]*"|'[^']*'|\S+)\s+)?([\s\S]+)$/i);
    if (sendAsMatch?.[1]?.trim()) {
      return { action: "send", text: sendAsMatch[1].trim() };
    }
  }
  if (!trimmed.startsWith("/")) {
    return { action: "send", text: trimmed };
  }
  return null;
}
function parseSlashCommandToMessage(rawCmd) {
  const parsed = parseSlashCommandAction(rawCmd);
  return parsed?.text ?? null;
}
function safeJsonForInlineScript(value) {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}
function isProseBeautifierScript(content) {
  if (!content || content.length > 2e5) return false;
  if (/\b(?:registerMvuSchema|registerVariableSchema)\b/.test(content)) return false;
  const stylesMesText = /#chat\b[\s\S]{0,80}\.mes(?:_text)?\b/.test(content) || /\.mes_text(?:\.[a-zA-Z0-9_-]+|\s*\{|\s+[a-zA-Z.#[]|['"`])/.test(content);
  const touchesDom = /\bcreateElement\b|\bMutationObserver\b|\bquerySelector(?:All)?\b|\bgetElementById\b|\bappendChild\b|\binsertAdjacentHTML\b|\binnerHTML\b|\$\s*\(|\bjQuery\b|<style\b/i.test(content);
  return stylesMesText && touchesDom;
}
function escapeHtmlBasic(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function proseTextToStMesHtml(text, separateLines = false) {
  const formatText = (part) => escapeHtmlBasic(part).replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>").replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>").replace(/“[^”\n]+”|「[^」\n]+」|『[^』\n]+』/g, "<q>$&</q>");
  let escaped = "";
  let offset = 0;
  for (const token of text.matchAll(/<!--[\s\S]*?-->|(?<!`)(`+)(?!`)([\s\S]*?)(?<!`)\1(?!`)/g)) {
    escaped += formatText(text.slice(offset, token.index));
    if (token[1]) escaped += "<code>" + escapeHtmlBasic(token[2].replace(/\r?\n/g, " ")) + "</code>";
    offset = token.index + token[0].length;
  }
  escaped += formatText(text.slice(offset));
  const lines = escaped.split(/\r?\n/);
  const blocks = [];
  let para = [];
  const flushPara = () => {
    if (para.length === 0) return;
    const joined = para.join("<br>");
    blocks.push(`<p>${joined}</p>`);
    para = [];
  };
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flushPara();
      continue;
    }
    if (/^[-*_]{3,}$/.test(trimmed)) {
      flushPara();
      blocks.push("<hr>");
      continue;
    }
    if (trimmed.startsWith("&gt;")) {
      flushPara();
      blocks.push('<blockquote class="story-quote">' + trimmed.replace(/^&gt;\s*/, "") + "</blockquote>");
      continue;
    }
    para.push(trimmed);
    if (separateLines) flushPara();
  }
  flushPara();
  return blocks.join("\n");
}
function buildProseBeautifierSrcDoc(proseText, scripts, opts) {
  const mesId = opts.currentMessageId ?? 0;
  const safeChar = escapeHtmlBasic(opts.charName || "Character");
  const mesHtml = proseTextToStMesHtml(proseText);
  const scriptTags = buildInlineHelperTags(scripts);
  const bodyHtml = `<style>
#chat { width: 100%; }
#chat .mes { width: 100%; }
#chat .mes_text { font-size: 14.5px; line-height: 1.85; color: #e5d9c3; word-break: break-word; }
#chat .mes_text p { margin: 0 0 0.85em 0; }
#chat .mes_text p:last-child { margin-bottom: 0; }
#chat .mes_text q { quotes: none; color: #99c69b; }
</style>
<div id="chat">
  <div class="mes" mesid="${mesId}" is_user="false" ch_name="${safeChar}">
    <div class="mes_block">
      <div class="mes_text">${mesHtml}</div>
    </div>
  </div>
</div>
${scriptTags}
<script>
window.addEventListener('DOMContentLoaded', function(){
  try {
    if (typeof window.eventEmit === 'function' && window.tavern_events) {
      window.eventEmit(window.tavern_events.CHARACTER_MESSAGE_RENDERED, ${mesId});
    }
  } catch (e) {}
});
</script>`;
  return buildSandboxedSrcDoc(bodyHtml, { ...opts, liteProseMode: true });
}
function getBuiltinHelperModule(specifier) {
  function npmPackage(path) {
    if (/^zod4?(?:@[\w.+~-]+)?(?:\/v4)?(?:\/\+esm)?$/.test(path)) return "zod";
    if (/^lodash(?:-es)?(?:@[\w.+~-]+)?(?:\/\+esm)?$/.test(path)) return "lodash";
    if (/^jquery(?:@[\w.+~-]+)?(?:\/\+esm)?$/.test(path)) return "jquery";
    if (/^(?:js-)?yaml(?:@[\w.+~-]+)?(?:\/\+esm)?$/.test(path)) return "yaml";
    return void 0;
  }
  if (specifier === "mvu_zod") return "mvu_zod";
  const bare = npmPackage(specifier);
  if (bare) return bare;
  let url;
  try {
    url = new URL(specifier);
  } catch {
    return void 0;
  }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.port) return void 0;
  if (["cdn.jsdelivr.net", "testingcf.jsdelivr.net", "fastly.jsdelivr.net", "gcore.jsdelivr.net"].includes(url.hostname)) {
    if (/^\/gh\/StageDog\/tavern_resource(?:@[^/]+)?\/dist\/util\/mvu_zod\.js$/i.test(url.pathname)) return "mvu_zod";
    if (/^\/gh\/[\w.-]+\/MagVarUpdate(?:@[^/]+)?\/(?:artifact\/)?(?:bundle|index)(?:\.min)?\.m?js$/i.test(url.pathname)) return "mvu";
    return url.pathname.startsWith("/npm/") ? npmPackage(url.pathname.slice(5)) : void 0;
  }
  if (url.hostname === "esm.sh" || url.hostname === "unpkg.com") return npmPackage(url.pathname.slice(1));
  return void 0;
}
function bindHelperImport(clause, expression) {
  const importId = /^[$_\p{ID_Start}][$\p{ID_Continue}\u200c\u200d]*$/u;
  const bindings = [];
  function bind(local, member) {
    bindings.push("const " + local + " = " + expression(member) + ";");
  }
  let remaining = clause.trim();
  if (!remaining) return bindings;
  if (!remaining.startsWith("{") && !remaining.startsWith("*")) {
    const comma = remaining.indexOf(",");
    const name = (comma < 0 ? remaining : remaining.slice(0, comma)).trim();
    if (!importId.test(name)) return void 0;
    bind(name, "default");
    if (comma < 0) return bindings;
    remaining = remaining.slice(comma + 1).trim();
  }
  if (remaining.startsWith("*")) {
    const name = /^\*\s*as\s+(.+)$/.exec(remaining)?.[1];
    if (!name || !importId.test(name)) return void 0;
    bind(name, "*");
  } else if (remaining.startsWith("{") && remaining.endsWith("}")) {
    const members = remaining.slice(1, -1).trim().replace(/,\s*$/, "");
    if (!members) return bindings;
    for (const entry of members.split(",")) {
      const [member, alias, ...extra] = entry.trim().split(/\s+as\s+/);
      const local = alias ?? member;
      if (extra.length || !importId.test(member) || !importId.test(local)) return void 0;
      bind(local, member);
    }
  } else {
    return void 0;
  }
  return bindings;
}
var INLINE_HELPER_MODULE_RESOLVER = `(module, member) => {
  let library;
  let extra;
  if (module === 'zod') { library = window.z; extra = { z: library, Zod: library }; }
  else if (module === 'lodash') { library = window._; extra = { _: library, lodash: library }; }
  else if (module === 'jquery') { library = $; extra = { $: library, jQuery: library }; }
  else if (module === 'yaml') { library = window.YAML; extra = { YAML: library, yaml: library }; }
  else if (module === 'mvu') { library = window.Mvu; extra = { Mvu: library }; }
  else if (module === 'mvu_zod') { extra = { registerMvuSchema: window.registerMvuSchema }; }
  if (!extra || (module === 'mvu_zod' ? typeof extra.registerMvuSchema !== 'function' : !library)) {
    throw new Error('Tavern Helper: built-in module unavailable: ' + module);
  }
  const defaultExport = module === 'lodash' && typeof library.default === 'function' ? library.default : library;
  if (member === '*') {
    return Object.freeze(library ? { ...library, ...extra, default: defaultExport } : { ...extra });
  }
  if (member === 'default' && library) return defaultExport;
  if (Object.hasOwn(extra, member)) return extra[member];
  if (library && Object.hasOwn(library, member)) return library[member];
  throw new Error('Tavern Helper: ' + module + ' does not provide export ' + member);
}`;
function sanitizeHelperScriptForInlineStage(content, resolver = "__tavernImport") {
  const fenceMatch = /^\s*```(?:[a-zA-Z0-9_-]+)?[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```\s*$/.exec(content);
  if (fenceMatch) {
    content = fenceMatch[1];
  }
  const imports = [];
  let result = "";
  let cursor = 0;
  if (/(?<![\w$.])(?:import|export)\b/.test(content)) {
    const code = stripLiteral(content, { fillChar: "_" });
    const tokens = /(?<![\w$.])(?:import|export)\b|[()[\]{}]/gm;
    const dynamicImport = /import\s*\(\s*(['"])([^'"\r\n]+)\1\s*\)/y;
    const staticImport = /import\s*(?:((?:[$\p{ID_Continue}]+\s*,?\s*)?(?:\{[^}]*\}|\*\s*as\s+[$\p{ID_Continue}]+)?)\s*from\s*)?(['"])([^'"\r\n]*)\2(?:\s*(?:with|assert)\s*\{[^}]*\})?[ \t]*;?/uy;
    const exportPrefix = /export\s*(?:(\{[^}]*\}[ \t]*;?)|(type\s+[$\p{ID_Continue}]+\s*=[^;\r\n]*;?)|(default\b)\s*|(?=(?:const|let|var|function|async\s+function|class)\b))/uy;
    const namedDeclaration = /^(?:(?:async\s+)?function\b\s*\*?\s*|class\s+)(?!extends\b)[$_\p{ID_Start}]/u;
    let depth = 0;
    for (const match of code.matchAll(tokens)) {
      if (match.index < cursor) continue;
      const token = match[0].trimStart();
      if (token.length === 1) {
        depth += "([{".includes(token) ? 1 : -1;
        continue;
      }
      if (token === "import") {
        dynamicImport.lastIndex = match.index;
        const literal = dynamicImport.exec(code);
        if (literal) {
          const offset = match.index + literal[0].indexOf(literal[1]) + 1;
          const builtin = getBuiltinHelperModule(content.slice(offset, offset + literal[2].length));
          if (builtin) {
            result += content.slice(cursor, match.index) + "Promise.resolve(" + resolver + "(" + JSON.stringify(builtin) + ', "*"))';
            cursor = dynamicImport.lastIndex;
            continue;
          }
        }
      }
      if (depth !== 0) continue;
      const index = match.index + match[0].length - token.length;
      const isImport = code.startsWith("import", index);
      const pattern = isImport ? staticImport : exportPrefix;
      pattern.lastIndex = index;
      const statement = pattern.exec(code);
      if (!statement) continue;
      const end = pattern.lastIndex;
      let replacement = "";
      if (isImport) {
        const offset = index + statement[0].indexOf(statement[2]) + 1;
        const specifier = content.slice(offset, offset + statement[3].length);
        const builtin = getBuiltinHelperModule(specifier);
        const clause = statement[1] ?? "";
        const bindings = builtin && bindHelperImport(clause, (member) => resolver + "(" + JSON.stringify(builtin) + ", " + JSON.stringify(member) + ")");
        if (bindings) {
          imports.push(...bindings);
          replacement = "\n";
        } else if (!/^https?:\/\//i.test(specifier)) {
          continue;
        } else {
          let url;
          try {
            url = new URL(specifier);
          } catch {
          }
          if (url && url.protocol === "https:" && !url.username && !url.password) {
            const local = resolver + "Module" + imports.length;
            const remote = bindHelperImport(clause, (member) => member === "*" ? local : local + "[" + JSON.stringify(member) + "]");
            if (remote) imports.push("const " + local + " = await window.__tavernImportModule(" + safeJsonForInlineScript(url.href) + ");", ...remote);
            else imports.push("throw new Error('Invalid helper import');");
          } else if (clause) {
            imports.push("throw new Error(" + safeJsonForInlineScript("\u65E0\u6548\u7684\u6A21\u5757\u6765\u6E90 " + specifier) + ");");
          }
        }
      } else if (statement[1] || statement[2]) {
        replacement = "// [stripped export]\n";
      } else if (statement[3] && !namedDeclaration.test(code.slice(end))) {
        let binding = "__tavernDefaultExport";
        while (code.includes(binding)) binding += "_";
        replacement = "const " + binding + " = ";
      }
      result += content.slice(cursor, index) + replacement;
      cursor = end;
    }
  }
  return ((imports.length ? imports.join("\n") + "\n" : "") + result + content.slice(cursor)).replace(/<\/script(?=[\s/>])/gi, (tag) => "<\\/" + tag.slice(2));
}
function substituteHelperScriptMacros(content, macros) {
  if (!macros || !content.includes("{{")) return content;
  let out = content;
  if (typeof macros.userName === "string" && macros.userName) {
    out = out.replace(/\{\{user\}\}/gi, () => macros.userName);
  }
  if (typeof macros.charName === "string" && macros.charName) {
    out = out.replace(/\{\{char\}\}/gi, () => macros.charName);
  }
  return out;
}
function buildInlineHelperTags(scripts, macros) {
  const resolved = withHelperScriptIds(scripts);
  const registrations = resolved.map(({ content }) => {
    const declaration = /^[\t ]*const slot\s*=\s*(['"])(__[\w$]+__)\1;/m.exec(content);
    return declaration && /\bW\[slot\]\?\.(?:destroy|dispose)\(/.test(content) && /\bW\[slot\]\s*=/.test(content) && /\b\w+\(window,/.test(content) ? declaration : null;
  });
  const slotCounts = /* @__PURE__ */ new Map();
  for (const match of registrations) if (match) slotCounts.set(match[2], (slotCounts.get(match[2]) ?? 0) + 1);
  const metadata = resolved.map(({ id, name, button, info }) => [
    id,
    { id, name, info: typeof info === "string" ? info : "", inferButtons: !button, buttons: button?.buttons ?? [] }
  ]);
  const tags = [`<script>window.__TAVERN_SCRIPT_REGISTRY__ = new Map(${safeJsonForInlineScript(metadata)});</script>`];
  for (const [index, script] of resolved.entries()) {
    const match = registrations[index];
    let content = substituteHelperScriptMacros(script.content, macros);
    if (match && (slotCounts.get(match[2]) ?? 0) > 1) {
      content = content.slice(0, match.index) + "const slot = " + JSON.stringify(match[2] + ":" + script.id) + ";" + content.slice(match.index + match[0].length);
    }
    const id = safeJsonForInlineScript(script.id);
    const name = safeJsonForInlineScript(script.name);
    let resolver = "__tavernImport";
    while (content.includes(resolver)) resolver += "_";
    const body = sanitizeHelperScriptForInlineStage(content, resolver);
    tags.push(
      `<script>window.__TAVERN_CURRENT_SCRIPT__ = ${name}; window.__TAVERN_CURRENT_SCRIPT_ID__ = ${id};</script>`,
      `<script>
(async function(){
  const getScriptId = () => ${id};
  const getScriptName = () => ${name};
  const getScriptInfo = () => window.__tavernGetScriptInfo(${id});
  const replaceScriptInfo = (info) => window.__tavernReplaceScriptInfo(${id}, info);
  const getButtonEvent = (name) => window.__tavernGetButtonEvent(${id}, name);
  const getScriptButtons = () => window.__tavernGetScriptButtons(${id});
  const replaceScriptButtons = (buttons) => window.__tavernReplaceScriptButtons(${id}, buttons);
  const appendInexistentScriptButtons = (buttons) => window.__tavernAppendInexistentScriptButtons(${id}, buttons);
  const { eventOn, eventOnButton, eventOnce, eventMakeFirst, eventMakeLast, $, jQuery } = window.__tavernScriptCallbacks(${name}, ${id});
  const TavernHelper = Object.assign(Object.create(window.TavernHelper), {
    getScriptId, getScriptName, getScriptInfo, replaceScriptInfo, getButtonEvent, getScriptButtons, replaceScriptButtons, appendInexistentScriptButtons,
    eventOn, eventOnButton, eventOnce, eventMakeFirst, eventMakeLast,
  });
  ${body.includes(resolver + "(") ? "const " + resolver + " = " + INLINE_HELPER_MODULE_RESOLVER + ";" : ""}
  try {
${body}
  } catch (e) { window.__tavernReportScriptError(${name}, e); }
})();
</script>`,
      "<script>window.__TAVERN_CURRENT_SCRIPT__ = ''; window.__TAVERN_CURRENT_SCRIPT_ID__ = '';</script>"
    );
  }
  return tags.join("\n");
}
function buildHelperScriptsStageHtml(scripts, macros) {
  return `<div id="tavern-helper-stage" style="min-height:1px;position:relative;"></div>
${buildInlineHelperTags(scripts, macros)}`;
}
function buildVueTag(html) {
  const needsVue = /\bVue\b|\bcreateObjectURL\b/.test(html) && !/<script\b[^>]*\bsrc\s*=\s*['"][^'"]*\/vue(?:@|[./-])/i.test(html);
  return needsVue ? '<script src="https://testingcf.jsdelivr.net/npm/vue@3.5.13/dist/vue.global.prod.js"></script>' : "";
}
var INLINE_MODULE_IMPORTER_SNIPPET = `
  (function(){
    const modules = new Map();
    window.__tavernImportModule = function(specifier) {
      const url = new URL(specifier);
      if (url.protocol !== 'https:' || url.username || url.password) {
        return Promise.reject(new Error('\u65E0\u6548\u7684\u6A21\u5757\u6765\u6E90 ' + specifier));
      }
      const target = url.href;
      if (modules.has(target)) return modules.get(target);
      const task = import(target).catch(function(error) {
        // Do not retry an ESM body that has already run and thrown.
        if (!/failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed/i.test(error.message)) throw error;
        return new Promise(function(resolve, reject) {
          const tag = document.createElement('script');
          tag.src = target;
          tag.onload = function(){ tag.remove(); resolve({ default: window }); };
          tag.onerror = function(){ tag.remove(); reject(error); };
          document.head.appendChild(tag);
        });
      });
      modules.set(target, task);
      task.catch(function(){ modules.delete(target); });
      return task;
    };
  })();`;
function buildSandboxedSrcDoc(rawHtml, opts) {
  const chatMessages = opts.liteProseMode ? [] : (opts.storyTurns ?? []).map((t) => ({
    message_id: t.index,
    name: t.userOnly ? t.userName || opts.userName : opts.charName,
    role: t.userOnly ? "user" : "assistant",
    is_user: Boolean(t.userOnly),
    is_system: false,
    is_hidden: false,
    mes: t.userOnly ? t.userMessage ?? "" : t.narrative,
    message: t.userOnly ? t.userMessage ?? "" : t.narrative,
    data: t.statData === void 0 ? void 0 : { stat_data: t.statData },
    extra: {}
  }));
  const currentId = typeof opts.currentMessageId === "number" ? opts.currentMessageId : chatMessages.length > 0 ? chatMessages[chatMessages.length - 1].message_id : 0;
  const statFloorId = currentId === 0 && (opts.storyTurns?.length ?? 0) > 0 ? null : currentId;
  const currentRow = chatMessages.find((row) => row.message_id === statFloorId);
  if (currentRow) currentRow.data = { stat_data: opts.statData };
  const allGreetings = opts.liteProseMode ? currentId === 0 ? opts.greetings?.length ? opts.greetings.map(() => "") : [""] : [] : Array.isArray(opts.greetings) && opts.greetings.length > 0 ? opts.greetings : typeof opts.currentNarrative === "string" && currentId === 0 ? [opts.currentNarrative] : [];
  const activeGreetingIdx = typeof opts.activeGreetingIndex === "number" ? Math.max(0, Math.min(Math.max(0, allGreetings.length - 1), opts.activeGreetingIndex)) : 0;
  if (allGreetings.length > 0) {
    const existingZero = chatMessages.findIndex((m) => m.message_id === 0);
    const zeroObj = {
      message_id: 0,
      name: opts.charName,
      role: "assistant",
      is_user: false,
      is_system: false,
      is_hidden: false,
      mes: allGreetings[activeGreetingIdx] ?? allGreetings[0] ?? "",
      message: allGreetings[activeGreetingIdx] ?? allGreetings[0] ?? "",
      swipe_id: activeGreetingIdx,
      swipes: allGreetings,
      data: statFloorId === 0 ? { stat_data: opts.statData } : void 0,
      extra: {}
    };
    if (existingZero >= 0) {
      chatMessages[existingZero] = zeroObj;
    } else {
      chatMessages.unshift(zeroObj);
    }
  }
  if (typeof opts.currentNarrative === "string" && currentId !== 0) {
    const existingIdx = chatMessages.findIndex((m) => m.message_id === currentId);
    const currentStatData = existingIdx >= 0 ? chatMessages[existingIdx].data?.stat_data ?? opts.statData : opts.statData;
    const currentObj = {
      message_id: currentId,
      name: opts.charName,
      role: "assistant",
      is_user: false,
      is_system: false,
      is_hidden: false,
      mes: opts.currentNarrative,
      message: opts.currentNarrative,
      data: { stat_data: currentStatData },
      extra: {}
    };
    if (existingIdx >= 0) {
      chatMessages[existingIdx] = currentObj;
    } else {
      chatMessages.push(currentObj);
      chatMessages.sort((a, b) => a.message_id - b.message_id);
    }
  }
  const vueTag = opts.liteProseMode ? "" : buildVueTag(rawHtml);
  const moduleImporter = opts.liteProseMode ? "" : INLINE_MODULE_IMPORTER_SNIPPET;
  const bridgeScript = sandboxJQueryScript(Boolean(opts.liteProseMode)) + `<script>
(function(){${moduleImporter}
  const WID = ${safeJsonForInlineScript(opts.widgetId)};
  let STAT = ${safeJsonForInlineScript(opts.statData ?? {})};
  const INITIAL_SCOPED_VARS = ${safeJsonForInlineScript(opts.scopedVariables ?? {})};
  const CHAR = ${safeJsonForInlineScript(opts.charName || "Character")};
  const USER = ${safeJsonForInlineScript(opts.userName || "User")};
  let chatId = ${safeJsonForInlineScript(opts.chatSlot || "default")};
  const CHAT = ${safeJsonForInlineScript(chatMessages)};
  const CURRENT_ID = ${safeJsonForInlineScript(currentId)};
  let LAST_MESSAGE_ID = CHAT.length > 0 ? CHAT[CHAT.length - 1].message_id : CURRENT_ID;
  // Text handed to the composer by createChatMessages()//setinput, so a following /trigger can send it.
  let STAGED_INPUT = '';
  const FIXED_STAT_FLOOR = ${safeJsonForInlineScript(opts.currentMessageId === void 0 ? false : statFloorId)};
  let writeTurnId = ${safeJsonForInlineScript(opts.storyTurns?.at(-1)?.turnId ?? null)};
  let writeGreetingIndex = ${safeJsonForInlineScript(opts.activeGreetingIndex ?? null)};
  function statWriteScope(){
    return { cardId: ${safeJsonForInlineScript(opts.cardId ?? "")} || undefined,
      chatSlot: chatId, turnId: writeTurnId, greetingIndex: writeGreetingIndex ?? undefined };
  }
  let LAST_PUSHED_STAT_JSON = '';
  let pendingHostWrite = null;
  const EXT = ${safeJsonForInlineScript(opts.customExtensions ?? {})};
  let WORLDBOOKS = ${safeJsonForInlineScript(opts.liteProseMode ? [] : opts.worldbooks ?? [])};
  let WORLDBOOK_NAMES = ${safeJsonForInlineScript(
    opts.liteProseMode ? [] : Array.isArray(opts.worldbookNames) ? opts.worldbookNames : (opts.worldbooks ?? []).map((b) => b.name)
  )};
  let CHAR_WORLDBOOK_NAME = ${safeJsonForInlineScript(opts.charWorldbookName ?? null)};
  let PRESET_NAMES = ${safeJsonForInlineScript(Array.isArray(opts.presetNames) ? opts.presetNames : [])};
  let ACTIVE_PRESET_NAME = ${safeJsonForInlineScript(opts.activePresetName ?? "")};
  const CHAR_DATA = ${safeJsonForInlineScript(opts.charData ?? { name: opts.charName || "Character" })};
  const REGEX_SCRIPTS = ${safeJsonForInlineScript(
    (opts.regexScripts ?? []).map((r) => ({
      findRegex: r.findRegex,
      replaceString: r.replaceString,
      disabled: Boolean(r.disabled),
      placement: Array.isArray(r.placement) ? r.placement : [],
      trimStrings: Array.isArray(r.trimStrings) ? r.trimStrings : [],
      markdownOnly: Boolean(r.markdownOnly),
      promptOnly: Boolean(r.promptOnly),
      minDepth: typeof r.minDepth === "number" ? r.minDepth : null,
      maxDepth: typeof r.maxDepth === "number" ? r.maxDepth : null
    }))
  )};
  const WORLDBOOK_CACHE = new Map();
  const PENDING_WB_REQS = new Map();
  const PENDING_MSG_REQS = new Map();
  let wbReqSeq = 0;
  let msgReqSeq = 0;
  if (Array.isArray(WORLDBOOKS)) {
    for (let i = 0; i < WORLDBOOKS.length; i++) {
      const b = WORLDBOOKS[i];
      if (b && b.name) {
        WORLDBOOK_CACHE.set(b.name, cloneDeep(b.entries || []));
        if (WORLDBOOK_NAMES.indexOf(b.name) === -1) WORLDBOOK_NAMES.push(b.name);
      }
    }
  }
  const LISTENERS = new Map();
  const apiRequests = new Map();
  if (typeof window.fetch === 'function') {
    const requestPrefix = Math.random().toString(36).slice(2);
    let sequence = 0;
    window.fetch = (${createChatApiFetch.toString()})(window.fetch.bind(window), function(mode, payload, signal){
      return new Promise(function(resolve, reject){
        const requestId = requestPrefix + '-' + (++sequence);
        function finish(){
          clearTimeout(timer);
          apiRequests.delete(requestId);
          if (signal) signal.removeEventListener('abort', abort);
        }
        function abort(){ finish(); reject(signal.reason); }
        const timer = setTimeout(function(){ finish(); reject(new Error('\u5916\u90E8\u6A21\u578B\u8F6C\u53D1\u8D85\u65F6')); }, mode === 'generate' ? 190000 : 40000);
        apiRequests.set(requestId, function(result){ finish(); resolve(result); });
        if (signal && signal.aborted) return abort();
        if (signal) signal.addEventListener('abort', abort, { once: true });
        window.parent.postMessage({ widgetId: WID, type: 'tavern:apiProxy', requestId, mode, payload }, '*');
      });
    }, document.baseURI);
  }
  ${buildSandboxExportBridgeScript()}
  if (${opts.helperRuntime ? "true" : "false"}) {
    window.alert = text => window.parent.postMessage({ type: 'tavern:alert', widgetId: WID, text: String(text) }, '*');
  }

  function reportScriptError(scriptName, err, loc){
    try {
      const msg = (err && typeof err === 'object' && err.message) ? String(err.message) : String(err || 'Unknown script error');
      const stack = (err && typeof err === 'object' && err.stack) ? String(err.stack) : '';
      const detail = [loc ? String(loc) : '', stack].filter(Boolean).join('\\n').slice(0, 1200);
      const name = String(scriptName || window.__TAVERN_CURRENT_SCRIPT__ || 'script');
      try { console.error('[TavernScriptError][' + name + ']', err || msg, loc || ''); } catch {}
      const payload = { widgetId: WID, type: 'tavern:scriptError', scriptName: name, message: msg };
      if (detail) payload.detail = detail;
      window.parent.postMessage(payload, '*');
    } catch(e){}
  }
  window.__tavernReportScriptError = reportScriptError;
  window.addEventListener('error', function(evt){
    if (evt && evt.message) {
      const loc = evt.filename ? (evt.filename + ':' + (evt.lineno || 0) + ':' + (evt.colno || 0)) : '';
      reportScriptError(window.__TAVERN_CURRENT_SCRIPT__ || 'runtime', evt.error || evt.message, loc);
    }
  });
  window.addEventListener('unhandledrejection', function(evt){
    if (evt && evt.reason) reportScriptError(window.__TAVERN_CURRENT_SCRIPT__ || 'async', evt.reason);
  });

  function cloneDeep(v){
    try { return JSON.parse(JSON.stringify(v)); } catch(e){ return v; }
  }
  function canonicalizeJson(v){
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(canonicalizeJson);
    const out = {};
    const keys = Object.keys(v).sort();
    for (let i = 0; i < keys.length; i++){
      const k = keys[i];
      if (v[k] !== undefined) out[k] = canonicalizeJson(v[k]);
    }
    return out;
  }
  function canonicalJson(v){
    try { return JSON.stringify(canonicalizeJson(v)); } catch(e){ return JSON.stringify(v); }
  }
  function getByPath(obj, path, def){
    if (obj == null || !path) return obj === undefined ? def : obj;
    const parts = Array.isArray(path) ? path : String(path).replace(/\\[(\\d+)\\]/g, '.$1').split('.').filter(Boolean);
    let cur = obj;
    for (let i = 0; i < parts.length; i++){
      if (cur == null || typeof cur !== 'object') return def;
      cur = cur[parts[i]];
    }
    return cur === undefined ? def : cur;
  }
  function reservedKey(key){
    return key === '__proto__' || key === 'constructor' || key === 'prototype';
  }
  function setByPath(obj, path, val){
    if (obj == null || !path) return obj;
    const parts = Array.isArray(path) ? path : String(path).replace(/\\[(\\d+)\\]/g, '.$1').split('.').filter(Boolean);
    if (parts.some(reservedKey)) return obj;
    let cur = obj;
    for (let i = 0; i < parts.length - 1; i++){
      const k = parts[i];
      if (cur[k] == null || typeof cur[k] !== 'object') cur[k] = {};
      cur = cur[k];
    }
    if (parts.length > 0) cur[parts[parts.length - 1]] = val;
    return obj;
  }
  function mergeDeep(target){
    for (let i = 1; i < arguments.length; i++){
      const src = arguments[i];
      if (!src || typeof src !== 'object') continue;
      Object.keys(src).forEach(function(k){
        if (reservedKey(k)) return;
        if (src[k] && typeof src[k] === 'object' && !Array.isArray(src[k]) && target[k] && typeof target[k] === 'object' && !Array.isArray(target[k])) {
          mergeDeep(target[k], src[k]);
        } else {
          target[k] = cloneDeep(src[k]);
        }
      });
    }
    return target;
  }

  function unsetByPath(obj, path){
    if (obj == null || !path) return false;
    const parts = Array.isArray(path) ? path : String(path).replace(/\\[(\\d+)\\]/g, '.$1').split('.').filter(Boolean);
    if (parts.some(reservedKey)) return false;
    let cur = obj;
    for (let i = 0; i < parts.length - 1; i++){
      if (cur == null || typeof cur !== 'object') return false;
      cur = cur[parts[i]];
    }
    if (cur == null || typeof cur !== 'object' || parts.length === 0) return false;
    const last = parts[parts.length - 1];
    if (Array.isArray(cur)) {
      const idx = Number(last);
      if (Number.isNaN(idx) || idx < 0 || idx >= cur.length) return false;
      cur.splice(idx, 1);
      return true;
    }
    if (last in cur) { delete cur[last]; return true; }
    return false;
  }

  // Expose authentic full Lodash, Zod v4 & js-yaml from parent MCP App bundle (zero external CDN dependency)
  try {
    if (!window._ && window.parent && window.parent.__TAVERN_LODASH__) {
      window._ = window.parent.__TAVERN_LODASH__;
    }
    if (!window.z && window.parent && window.parent.__TAVERN_ZOD4__) {
      window.z = window.parent.__TAVERN_ZOD4__;
    }
    if (!window.YAML && window.parent && window.parent.__TAVERN_YAML__) {
      window.YAML = window.parent.__TAVERN_YAML__;
    }
  } catch(e){}

  if (!window._) {
    window._ = {
      get: getByPath,
      set: setByPath,
      unset: unsetByPath,
      add: function(a, b){ return (Number(a) || 0) + (Number(b) || 0); },
      has: function(o, p){ return getByPath(o, p, Symbol.for('__missing__')) !== Symbol.for('__missing__'); },
      cloneDeep: cloneDeep,
      merge: mergeDeep,
      assign: Object.assign,
      isEmpty: function(v){ return v == null || (Array.isArray(v) || typeof v === 'string' ? v.length === 0 : typeof v === 'object' ? Object.keys(v).length === 0 : false); },
      isObject: function(v){ return v !== null && typeof v === 'object'; },
      isArray: Array.isArray,
      isString: function(v){ return typeof v === 'string'; },
      isNumber: function(v){ return typeof v === 'number' && !Number.isNaN(v); },
      clamp: function(n, min, max){ return Math.min(Math.max(n, min), max); },
      debounce: function(fn, wait){ let t; return function(){ const a = arguments, c = this; clearTimeout(t); t = setTimeout(function(){ fn.apply(c, a); }, wait || 100); }; },
      throttle: function(fn, wait){ let last = 0; return function(){ const now = Date.now(); if (now - last >= (wait || 100)) { last = now; return fn.apply(this, arguments); } }; },
    };
  }

  if (!window.toastr) {
    const showToast = function(msg){
      try { window.parent.postMessage({ widgetId: WID, type: 'tavern:toast', text: String(msg || '') }, '*'); } catch(e){}
    };
    window.toastr = { info: showToast, success: showToast, warning: showToast, error: showToast };
  }

  function ownedCallback(fn, ownerScript = String(window.__TAVERN_CURRENT_SCRIPT__ || ''), ownerId = String(window.__TAVERN_CURRENT_SCRIPT_ID__ || '')){
    return function(...args){
      const prevName = window.__TAVERN_CURRENT_SCRIPT__;
      const prevId = window.__TAVERN_CURRENT_SCRIPT_ID__;
      window.__TAVERN_CURRENT_SCRIPT__ = ownerScript;
      window.__TAVERN_CURRENT_SCRIPT_ID__ = ownerId;
      try {
        const result = fn.apply(this, args);
        if (result && typeof result.then === 'function') return Promise.resolve(result).catch(e => reportScriptError(ownerScript || 'async', e));
        return result;
      } catch (e) { reportScriptError(ownerScript || 'runtime', e); }
      finally {
        window.__TAVERN_CURRENT_SCRIPT__ = prevName;
        window.__TAVERN_CURRENT_SCRIPT_ID__ = prevId;
      }
    };
  }
  const MESSAGE_ID_EVENTS = new Set([
    'message_swiped',
    'message_sent',
    'message_received',
    'message_edited',
    'message_updated',
    'user_message_rendered',
    'character_message_rendered',
  ]);
  function normalizeEventArgs(evt, args){
    if (!MESSAGE_ID_EVENTS.has(evt)) return args;
    const raw = args[0];
    let parsed = NaN;
    if (typeof raw === 'number' && Number.isInteger(raw)) {
      parsed = raw;
    } else if (typeof raw === 'string' && /^-?\\d+$/.test(raw.trim())) {
      parsed = Number(raw.trim());
    }
    if (!Number.isFinite(parsed)) {
      try { console.warn('[TavernEvents] Ignored "' + evt + '" with invalid message_id:', raw); } catch {}
      return null;
    }
    const next = args.slice();
    next[0] = parsed;
    return next;
  }
  function cloneEventArgs(args){
    if (!Array.isArray(args) || args.length === 0) return [];
    return args.map(function(item){
      if (item === null || item === undefined) return item;
      const t = typeof item;
      if (t === 'string' || t === 'number' || t === 'boolean') return item;
      if (t === 'function' || t === 'symbol') return undefined;
      try { return JSON.parse(JSON.stringify(item)); } catch { return undefined; }
    });
  }
  function dispatchListeners(evt, args, seen, pending){
    const normalized = normalizeEventArgs(evt, args);
    if (!normalized) return;
    for (const entry of (LISTENERS.get(evt) || []).slice()) {
      if (entry.once) eventRemoveListener(evt, entry.fn);
      if (seen && seen.has(entry.fn)) continue;
      if (seen) seen.add(entry.fn);
      const res = entry.invoke(...normalized);
      if (pending && res && typeof res.then === 'function') pending.push(res);
    }
  }
  async function dispatchListenersAsync(evt, args, seen){
    const normalized = normalizeEventArgs(evt, args);
    if (!normalized) return;
    for (const entry of (LISTENERS.get(evt) || []).slice()) {
      if (entry.once) eventRemoveListener(evt, entry.fn);
      if (seen && seen.has(entry.fn)) continue;
      if (seen) seen.add(entry.fn);
      try {
        await entry.invoke(...normalized);
      } catch (e) {
        reportScriptError(window.__TAVERN_CURRENT_SCRIPT__ || 'runtime', e);
      }
    }
  }
  let mvuUpdateEndedDepth = 0;
  function isMvuUpdateEndedEvent(evt){
    return evt === 'mag_variable_update_ended' || evt === 'mvu_variable_update_ended';
  }
  function emitLocalTracked(evt, args){
    const aliases = MVU_ALIASES.get(evt);
    const seen = aliases ? new Set() : null;
    const pending = [];
    dispatchListeners(evt, args, seen, pending);
    for (const alias of aliases || []) {
      if (LISTENERS.get(alias)?.length) dispatchListeners(alias, args, seen, pending);
    }
    return pending;
  }
  function emitLocal(evt, args){
    const trackMvu = isMvuUpdateEndedEvent(evt);
    if (trackMvu) mvuUpdateEndedDepth += 1;
    let pending = [];
    try {
      pending = emitLocalTracked(evt, args);
    } finally {
      if (trackMvu) {
        const release = () => { mvuUpdateEndedDepth = Math.max(0, mvuUpdateEndedDepth - 1); };
        if (pending.length > 0) Promise.allSettled(pending).then(release);
        else release();
      }
    }
    return pending.length > 0 ? Promise.all(pending).then(() => undefined) : Promise.resolve();
  }
  function relayEventToHost(evt, args){
    if (evt === 'VARIABLES_UPDATED' || typeof evt !== 'string' || !evt) return;
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({
          widgetId: WID,
          type: 'tavern:eventBroadcast',
          event: evt,
          args: cloneEventArgs(args),
        }, '*');
      }
    } catch {}
  }
  function eventEmit(evt, ...args){
    const done = emitLocal(evt, args);
    relayEventToHost(evt, args);
    return done;
  }
  async function emitLocalAsync(evt, args){
    const trackMvu = isMvuUpdateEndedEvent(evt);
    if (trackMvu) mvuUpdateEndedDepth += 1;
    try {
      const aliases = MVU_ALIASES.get(evt);
      const seen = new Set();
      await dispatchListenersAsync(evt, args, seen);
      for (const alias of aliases || []) {
        if (LISTENERS.get(alias)?.length) await dispatchListenersAsync(alias, args, seen);
      }
    } finally {
      if (trackMvu) mvuUpdateEndedDepth = Math.max(0, mvuUpdateEndedDepth - 1);
    }
  }
  async function eventEmitAndWait(evt, ...args){
    await emitLocalAsync(evt, args);
    relayEventToHost(evt, args);
  }
  async function emitPairAndWait(primary, secondary, ...args){
    const seen = new Set();
    await dispatchListenersAsync(primary, args, seen);
    if (secondary && secondary !== primary) {
      await dispatchListenersAsync(secondary, args, seen);
    }
    const hostEvents = parentContext()?.eventSource;
    if (hostEvents && hostEvents !== eventSource && hostEvents.emit) await hostEvents.emit(secondary || primary, ...args);
  }
  const INJECTED_PROMPTS = new Map();
  let injectedPromptSeq = 0;
  function injectPrompts(prompts){
    const ids = [];
    if (!Array.isArray(prompts)) return { uninject: () => {} };
    for (let i = 0; i < prompts.length; i++){
      const item = prompts[i];
      if (!item || typeof item !== 'object') continue;
      const id = (typeof item.id === 'string' && item.id.trim()) ? item.id : ('injected-' + (++injectedPromptSeq));
      ids.push(id);
      INJECTED_PROMPTS.set(id, {
        id,
        content: typeof item.content === 'string' ? item.content : String(item.content ?? ''),
        position: typeof item.position === 'string' ? item.position : 'in_chat',
        depth: typeof item.depth === 'number' && Number.isFinite(item.depth) ? item.depth : 0,
        role: (item.role === 'user' || item.role === 'assistant' || item.role === 'system') ? item.role : 'system',
        should_scan: Boolean(item.should_scan),
        filter: typeof item.filter === 'function' ? item.filter : null,
      });
    }
    return { uninject: () => uninjectPrompts(ids) };
  }
  function uninjectPrompts(ids){
    if (!Array.isArray(ids)) return;
    for (let i = 0; i < ids.length; i++){
      INJECTED_PROMPTS.delete(String(ids[i]));
    }
  }
  async function resolveActiveInjectedPrompts(){
    const out = [];
    for (const entry of INJECTED_PROMPTS.values()){
      if (!entry || entry.position === 'none') continue;
      if (typeof entry.filter === 'function'){
        let keep = true;
        try { keep = Boolean(await entry.filter()); } catch (e) { reportScriptError('injectPrompts.filter', e); keep = false; }
        if (!keep) continue;
      }
      const content = typeof entry.content === 'string' ? entry.content.trim() : '';
      if (!content) continue;
      out.push({
        id: entry.id,
        content,
        position: entry.position,
        depth: entry.depth,
        role: entry.role,
        should_scan: entry.should_scan,
      });
    }
    return out;
  }
  function registerListener(evt, fn, mode, owner, id){
    const stop = () => eventRemoveListener(evt, fn);
    if (typeof fn !== 'function') return { stop };
    if (mode === 'first' || mode === 'last') stop();
    const list = LISTENERS.get(evt) || [];
    const priority = mode === 'first' ? -1 : mode === 'last' ? 1 : 0;
    const entry = { fn, invoke: ownedCallback(fn, owner, id), once: mode === 'once', priority };
    if (!list.some(item => item.fn === fn)) {
      if (mode === 'first') {
        list.unshift(entry);
      } else if (mode === 'last') {
        list.push(entry);
      } else {
        const firstLastIdx = list.findIndex(item => item.priority > 0);
        if (firstLastIdx >= 0) list.splice(firstLastIdx, 0, entry);
        else list.push(entry);
      }
      LISTENERS.set(evt, list);
      const scriptId = id || getScriptId();
      const registry = window.__TAVERN_SCRIPT_REGISTRY__?.get(scriptId);
      const prefix = 'script_button::' + scriptId + '::';
      if (registry?.inferButtons && typeof evt === 'string' && evt.startsWith(prefix)) {
        const name = evt.slice(prefix.length);
        if (name && !registry.buttons.some(button => button.name === name)) setButtons(scriptId, [{ name, visible: true }], true);
      }
    }
    return { stop };
  }
  function eventOn(evt, fn){ return registerListener(evt, fn, 'on'); }
  function eventOnButton(name, fn){ return registerListener(getButtonEvent(name), fn, 'on'); }
  function eventMakeLast(evt, fn){ return registerListener(evt, fn, 'last'); }
  function eventMakeFirst(evt, fn){ return registerListener(evt, fn, 'first'); }
  function eventOnce(evt, fn){ return registerListener(evt, fn, 'once'); }
  function eventRemoveListener(evt, fn){
    const list = LISTENERS.get(evt) || [];
    LISTENERS.set(evt, list.filter(entry => entry.fn !== fn));
  }
  function eventClearEvent(evt){
    LISTENERS.delete(evt);
  }
  function eventClearListener(fn){
    if (typeof fn !== 'function') return;
    LISTENERS.forEach(function(list, evt){
      const next = list.filter(entry => entry.fn !== fn);
      if (next.length > 0) LISTENERS.set(evt, next);
      else LISTENERS.delete(evt);
    });
  }
  function eventClearAll(){
    LISTENERS.clear();
  }

  function normalizeVarPath(path){
    if (Array.isArray(path)) return path[0] === 'stat_data' ? path.slice(1) : path;
    const s = String(path || '').trim();
    if (s === 'stat_data') return '';
    return s.startsWith('stat_data.') ? s.slice('stat_data.'.length) : s;
  }
  function insertMissingDeep(target, src){
    if (!src || typeof src !== 'object') return target;
    Object.keys(src).forEach(function(k){
      if (reservedKey(k)) return;
      if (!(k in target) || target[k] === undefined) {
        target[k] = cloneDeep(src[k]);
      } else if (src[k] && typeof src[k] === 'object' && !Array.isArray(src[k]) && target[k] && typeof target[k] === 'object' && !Array.isArray(target[k])) {
        insertMissingDeep(target[k], src[k]);
      }
    });
    return target;
  }

  let LAST_SCOPED_REV = 0;
  const SCOPED_VARS = {
    global: cloneDeep(INITIAL_SCOPED_VARS.global || {}),
    preset: cloneDeep(INITIAL_SCOPED_VARS.preset || {}),
    character: cloneDeep(INITIAL_SCOPED_VARS.character || {}),
    chat: cloneDeep(INITIAL_SCOPED_VARS.chat || {}),
    script: Object.assign(Object.create(null), cloneDeep(INITIAL_SCOPED_VARS.script || {})),
  };
  function getScriptScopeBucket(scriptId){
    const key = String(scriptId || getScriptId() || '__default__');
    if (!Object.prototype.hasOwnProperty.call(SCOPED_VARS.script, key)) {
      SCOPED_VARS.script[key] = {};
    }
    return SCOPED_VARS.script[key];
  }
  function setScriptScopeBucket(scriptId, nextObj){
    const key = String(scriptId || getScriptId() || '__default__');
    SCOPED_VARS.script[key] = nextObj;
    return key;
  }
  function pushScopedVarUpdate(scope, data, scriptId){
    try {
      window.parent.postMessage({
        widgetId: WID,
        type: 'tavern:updateScopedVars',
        scope: scope,
        scriptId: scriptId,
        data: cloneDeep(data || {}),
      }, '*');
    } catch(e){}
    eventEmit('VARIABLES_UPDATED', STAT);
  }
  // #19 message-level fields are transient. Scope to this chat, stable turn and swipe,
  // never to an index alone (rollback can reuse an index for a different turn).
  const localExtras = new Map();
  const wrapperKeys = new Set(['stat_data', 'display_data', 'delta_data', 'initialized_lorebooks', 'schema']);
  function extrasKey(row){
    const target = parentContext()?.rowTarget?.(row);
    if (!target) return row;
    return JSON.stringify([target.kind, target.turnId, row.swipe_id ?? 0]);
  }
  function storeExtras(row, value){
    const extras = parentContext()?.rowExtras ?? localExtras;
    const key = extrasKey(row);
    const data = Object.fromEntries(Object.entries(value).filter(([k]) => !reservedKey(k) && !wrapperKeys.has(k)));
    extras.delete(key);
    if (Object.keys(data).length) extras.set(key, cloneDeep(data));
    if (extras.size > 256) extras.delete(extras.keys().next().value);
  }
  function saveMessageExtras(option, value){
    if (option?.type === 'message' && value?.stat_data && typeof value.stat_data === 'object') {
      storeExtras(resolveMessage(option.message_id).row, value);
    }
  }
  function resolveMessage(id){
    const host = helperHostChat();
    const rows = host || CHAT;
    const latest = id === undefined || id === null || id === '' || id === 'latest';
    const num = latest ? -1 : Number(id);
    const row = latest ? rows.findLast(r => !r.is_system)
      : Number.isInteger(num) && (num < 0 ? rows.at(num) : host ? rows[num] : rows.find(r => r.message_id === num));
    if (!row && !(latest && rows.length)) throw new RangeError('Message not found: ' + String(id ?? 'latest'));
    return { row, rows, fromHost: Boolean(host) };
  }
  function requireWritableMessage(option){
    if (option?.type !== 'message') return;
    const { row, rows, fromHost } = resolveMessage(option.message_id);
    const active = rows.findLast(r => !r.is_user && !r.is_system);
    if (!row || row !== active || (!fromHost && FIXED_STAT_FLOOR !== false && FIXED_STAT_FLOOR !== row.message_id)
        || ${opts.currentMessageId !== void 0 && currentId < (opts.storyTurns?.at(-1)?.index ?? currentId)}) {
      throw new Error('Only the active assistant message can update MVU variables');
    }
    if (option.swipe_id !== undefined && option.swipe_id !== 'current' && option.swipe_id !== (row.swipe_id ?? 0)) {
      throw new Error('Only the current swipe can update MVU variables');
    }
  }
  function isScopeOption(val){
    return Boolean(val && typeof val === 'object' && !Array.isArray(val) && typeof val.type === 'string');
  }
  function readScopeTarget(option){
    if (!isScopeOption(option) || option.type === 'message') {
      if (option?.type === 'message') {
        const { row, rows, fromHost } = resolveMessage(option.message_id);
        if (row?.is_user && row === rows.findLast(r => !r.is_system)) {
          return { kind: 'user_message', key: extrasKey(row), data: messageVariables(row, fromHost)[row.swipe_id ?? 0] ?? {} };
        }
        if (option.message_id === undefined || option.message_id === 'latest' || option.message_id === -1 || option.message_id === '-1') {
          return { kind: 'message', data: STAT, hasExplicitMessage: false };
        }
        const vars = row ? (messageVariables(row, fromHost)[row.swipe_id ?? 0] ?? {}) : {};
        const sd = (vars && typeof vars === 'object' && vars.stat_data && typeof vars.stat_data === 'object') ? vars.stat_data : vars;
        return { kind: 'message', data: sd || {}, hasExplicitMessage: true, rawMessageVars: vars };
      }
      return { kind: 'message', data: STAT, hasExplicitMessage: false };
    }
    const t = option.type;
    if (t === 'script') {
      return { kind: 'script', scriptId: option.script_id, data: getScriptScopeBucket(option.script_id) };
    }
    if (t === 'chat' || t === 'global' || t === 'character' || t === 'preset') {
      return { kind: t, data: SCOPED_VARS[t] };
    }
    return { kind: 'chat', data: SCOPED_VARS.chat };
  }
  function writeScopeTarget(target, nextObj, option){
    const cleaned = cloneDeep(nextObj && typeof nextObj === 'object' ? nextObj : {});
    if (target.kind === 'user_message') {
      const { row, rows } = resolveMessage(option.message_id);
      if (!row?.is_user || row !== rows.findLast(r => !r.is_system) || extrasKey(row) !== target.key ||
          (option.swipe_id != null && option.swipe_id !== 'current' && option.swipe_id !== (row.swipe_id ?? 0))) {
        throw new Error('User message changed while updating');
      }
      storeExtras(row, cleaned);
      return getVariables(option);
    }
    if (target.kind === 'message') {
      requireWritableMessage(option);
      saveMessageExtras(option, cleaned);
      const unwrapped = (cleaned.stat_data && typeof cleaned.stat_data === 'object') ? cleaned.stat_data : cleaned;
      if (Object.prototype.hasOwnProperty.call(unwrapped, 'stat_data')) {
        delete unwrapped.stat_data;
      }
      pushStatUpdate(unwrapped, undefined, option);
      return getVariables(option);
    }
    if (target.kind === 'script') {
      const resolvedKey = setScriptScopeBucket(target.scriptId, cleaned);
      pushScopedVarUpdate('script', cleaned, resolvedKey);
      return cloneDeep(cleaned);
    }
    SCOPED_VARS[target.kind] = cleaned;
    pushScopedVarUpdate(target.kind, cleaned, undefined);
    return cloneDeep(cleaned);
  }
  function getVariables(option){
    if (option?.type === 'message') {
      const { row, fromHost } = resolveMessage(option.message_id);
      if (!row) return {};
      const vars = messageVariables(row, fromHost)[row.swipe_id ?? 0];
      return vars ? cloneDeep(vars) : {};
    }
    const target = readScopeTarget(option);
    const snap = cloneDeep(target.data || {});
    if (target.kind === 'message') {
      return Object.assign({ stat_data: snap }, snap);
    }
    return snap;
  }
  function getAllVariables(){
    const statSnap = cloneDeep(STAT);
    return Object.assign(
      {},
      cloneDeep(SCOPED_VARS.global),
      cloneDeep(SCOPED_VARS.preset),
      cloneDeep(SCOPED_VARS.character),
      cloneDeep(SCOPED_VARS.chat),
      statSnap,
      { stat_data: statSnap },
    );
  }
  function getVariable(path, defOrOption, maybeDef){
    const hasOpt = isScopeOption(defOrOption);
    const target = hasOpt ? readScopeTarget(defOrOption) : readScopeTarget(undefined);
    const def = hasOpt ? maybeDef : defOrOption;
    const norm = target.kind === 'message' ? normalizeVarPath(path) : (Array.isArray(path) ? path : String(path || '').trim());
    if (!norm || (Array.isArray(norm) && norm.length === 0)) return cloneDeep(target.data || {});
    return getByPath(target.data || {}, norm, def);
  }
  function pushStatUpdate(nextStat, prevSnap = makeMvuSnapshot(STAT), option, notifyMvu = true){
    const cleaned = cloneDeep(nextStat || {});
    if (cleaned && typeof cleaned === 'object' && Object.prototype.hasOwnProperty.call(cleaned, 'stat_data')) {
      delete cleaned.stat_data;
    }
    STAT = cleaned;
    syncFloorVariables();
    const activeRow = helperHostChat()?.findLast(row => !row.is_user && !row.is_system);
    pendingHostWrite = activeRow ? { row: activeRow, swipe: activeRow.swipe_id ?? 0, stat: STAT } : null;
    LAST_PUSHED_STAT_JSON = canonicalJson(STAT);
    try {
      window.parent.postMessage({ widgetId: WID, type: 'tavern:updateStat', statData: STAT,
        scope: { ...statWriteScope(), messageVariables: option?.type === 'message' } }, '*');
    } catch(e){}
    eventEmit('VARIABLES_UPDATED', STAT);
    if (notifyMvu && mvuUpdateEndedDepth === 0) emitMvuEvent(MVU_EVENTS.VARIABLE_UPDATE_ENDED, makeMvuSnapshot(STAT), prevSnap);
  }
  function replaceVariables(next, option){
    const target = readScopeTarget(option);
    return writeScopeTarget(target, next || {}, option);
  }
  function insertVariables(patch, option){
    const target = readScopeTarget(option);
    const raw = (target.kind === 'message' && patch && typeof patch === 'object' && patch.stat_data && typeof patch.stat_data === 'object')
      ? patch.stat_data
      : (patch || {});
    const merged = insertMissingDeep(cloneDeep(target.data || {}), raw);
    return writeScopeTarget(target, merged, option);
  }
  function insertOrAssignVariables(patchOrPath, maybeValOrOption, maybeOption){
    if (typeof patchOrPath === 'string') {
      const target = readScopeTarget(maybeOption);
      const norm = target.kind === 'message' ? normalizeVarPath(patchOrPath) : patchOrPath.trim();
      const next = cloneDeep(target.data || {});
      if (!norm && maybeValOrOption && typeof maybeValOrOption === 'object') {
        return writeScopeTarget(target, maybeValOrOption, maybeOption);
      } else if (norm) {
        setByPath(next, norm, cloneDeep(maybeValOrOption));
        return writeScopeTarget(target, next, maybeOption);
      }
      return getVariables(maybeOption);
    }
    const target = readScopeTarget(maybeValOrOption);
    const raw = (target.kind === 'message' && patchOrPath && typeof patchOrPath === 'object' && patchOrPath.stat_data && typeof patchOrPath.stat_data === 'object')
      ? patchOrPath.stat_data
      : (patchOrPath || {});
    const merged = mergeDeep(cloneDeep(target.data || {}), raw);
    return writeScopeTarget(target, merged, maybeValOrOption);
  }
  function deleteVariable(path, option){
    const target = readScopeTarget(option);
    if (target.kind === 'message') requireWritableMessage(option);
    const norm = target.kind === 'message' ? normalizeVarPath(path) : (Array.isArray(path) ? path : String(path || '').trim());
    if (!norm || (Array.isArray(norm) && norm.length === 0)) {
      return { variables: getVariables(option), delete_occurred: false };
    }
    const next = cloneDeep(target.data || {});
    const occurred = unsetByPath(next, norm);
    if (occurred) writeScopeTarget(target, next, option);
    return { variables: getVariables(option), delete_occurred: occurred };
  }
  function updateVariablesWith(updater, option){
    const target = readScopeTarget(option);
    const prevSnap = cloneDeep(target.data || {});
    const prevJson = JSON.stringify(prevSnap);
    if (target.kind !== 'message') {
      const draft = cloneDeep(prevSnap);
      const slot = chatId;
      const finishScoped = (res) => {
        if (target.kind === 'chat' && (slot !== chatId || prevJson !== JSON.stringify(getVariables(option)))) {
          throw new Error('Chat variables changed while updating');
        }
        const nextObj = (res && typeof res === 'object') ? res : draft;
        return writeScopeTarget(target, nextObj, option);
      };
      try {
        const res = typeof updater === 'function' ? updater(draft) : draft;
        return res && typeof res.then === 'function' ? Promise.resolve(res).then(finishScoped) : finishScoped(res);
      } catch(e){
        reportScriptError('updateVariablesWith', e);
        return getVariables(option);
      }
    }
    requireWritableMessage(option);
    const originalScope = JSON.stringify(statWriteScope());
    const draft = Object.assign({ stat_data: cloneDeep(prevSnap) }, cloneDeep(prevSnap));
    const finish = (res) => {
      const targetObj = (res && typeof res === 'object') ? res : draft;
      const topClone = cloneDeep(targetObj);
      const sd = (targetObj.stat_data && typeof targetObj.stat_data === 'object') ? cloneDeep(targetObj.stat_data) : null;
      delete topClone.stat_data;
      const sdChanged = sd !== null && JSON.stringify(sd) !== prevJson;
      const nextStat = sdChanged || (sd && Object.keys(topClone).length === 0) ? sd : topClone;
      return writeScopeTarget(target, nextStat, option);
    };
    try {
      const res = typeof updater === 'function' ? updater(draft) : draft;
      if (res && typeof res.then === 'function') {
        return Promise.resolve(res).then((value) => {
          if (originalScope !== JSON.stringify(statWriteScope()) || prevJson !== JSON.stringify(STAT)) {
            throw new Error('MVU variables changed while the update was pending');
          }
          requireWritableMessage(option);
          return finish(value);
        });
      }
      return finish(res);
    } catch(e){
      reportScriptError('updateVariablesWith', e);
      return getVariables(option);
    }
  }

  function getCurrentMessageId(){
    const host = helperHostChat();
    if (host) {
      const idx = host.findIndex(r => !r.is_user && r.tavernTurnIndex === CURRENT_ID);
      if (idx >= 0) return idx;
    }
    return CURRENT_ID;
  }
  function getLastMessageId(){
    const chat = helperHostChat();
    return chat ? chat.length - 1 : LAST_MESSAGE_ID;
  }
  function parentContext(){
    try { return window.parent !== window ? window.parent.SillyTavern?.getContext?.() : null; } catch { return null; }
  }
  // The host chat includes the greeting and both sides of each story turn.
  // Share the same 0-based sequence across both helper and floor same-origin iframes.
  function helperHostChat(){
    const hostMessages = parentContext()?.chat;
    return Array.isArray(hostMessages) ? hostMessages : null;
  }
  function messageVariables(row, fromHost){
    const vars = baseMessageVariables(row, fromHost);
    const cache = parentContext()?.rowExtras ?? localExtras;
    if (!cache.size) return vars;
    const extras = cache.get(extrasKey(row));
    if (!extras) return vars;
    const swipe = row.swipe_id ?? 0;
    return { ...vars, [swipe]: { ...cloneDeep(extras), ...vars[swipe] } };
  }
  function baseMessageVariables(row, fromHost){
    if (fromHost) {
      const variables = row.variables ?? row.swipes_data ?? (row.data ? { [row.swipe_id ?? 0]: row.data } : {});
      if (pendingHostWrite?.row === row && pendingHostWrite.swipe === (row.swipe_id ?? 0)) {
        return { ...variables, [pendingHostWrite.swipe]: { ...variables[pendingHostWrite.swipe], stat_data: pendingHostWrite.stat } };
      }
      return variables;
    }
    if (!row.data && !row.__pendingUser) {
      const saved = parentContext()?.chat?.find(r => r.tavernTurnIndex === row.message_id);
      if (saved?.variables) return saved.variables;
    }
    return row.data ? { [row.swipe_id ?? 0]: row.data } : {};
  }
  function contextChat(){
    const host = helperHostChat();
    if (host) return host;
    for (const row of CHAT) {
      row.swipe_id ??= 0;
      const variables = messageVariables(row, false);
      row.variables = (row.swipes ?? [row.message]).map((_, i) => variables[i] ?? {});
    }
    return CHAT;
  }
  function syncFloorVariables(){
    const floorId = FIXED_STAT_FLOOR === false ? LAST_MESSAGE_ID : FIXED_STAT_FLOOR;
    const row = CHAT.find(r => r.message_id === floorId && !r.is_user && !r.is_system);
    if (row) row.data = { stat_data: cloneDeep(STAT) };
  }
  function getChatMessages(range, options){
    const hostMessages = helperHostChat();
    const messages = hostMessages ? hostMessages.map((row, i) => ({
      ...row, message_id: i, role: row.is_user ? 'user' : row.is_system ? 'system' : 'assistant', message: row.mes,
    })) : CHAT;
    let selected = selectChatRange(messages, range);
    if (options?.role && options.role !== 'all') selected = selected.filter(row => row.role === options.role);
    if (options?.hide_state === 'hidden') selected = selected.filter(row => Boolean(row.is_hidden));
    else if (options?.hide_state === 'unhidden') selected = selected.filter(row => !row.is_hidden);
    return selected.map(row => {
      const swipe = row.swipe_id ?? 0;
      const swipes = row.swipes ?? [row.message];
      const variables = messageVariables(hostMessages?.[row.message_id] ?? row, Boolean(hostMessages));
      const swipesData = swipes.map((_, i) => variables[i] ?? {});
      return cloneDeep({ extra: {}, ...row, data: swipesData[swipe] ?? {}, swipe_id: swipe, swipes, swipes_data: swipesData });
    });
  }
  function selectChatRange(messages, range){
    if (range === undefined || range === null || range === '') {
      return messages;
    }
    const tail = () => (messages.length > 0 ? [messages[messages.length - 1]] : []);
    let raw = String(range).trim();
    if (raw === '-1') return tail();
    const currentMsgId = getCurrentMessageId();
    // A bare currentMessageId macro must keep the "fall back to the newest floor" behaviour,
    // so it is resolved before generic macro substitution.
    if (raw === '{{currentMessageId}}') {
      const cur = messages.find(function(m){ return m.message_id === currentMsgId; });
      return cur ? [cur] : tail();
    }
    // SillyTavern ranges routinely embed macros, e.g. '0-{{lastMessageId}}' or '{{n}}-{{lastMessageId}}'.
    // Resolve them first so the numeric patterns below actually match instead of falling back to "all".
    if (raw.indexOf('{{') >= 0) {
      raw = raw.replace(/\\{\\{\\s*([^{}]+?)\\s*\\}\\}/g, function(full, key){
        const name = String(key).toLowerCase();
        if (name === 'lastmessageid') return String(messages.length > 0 ? messages[messages.length - 1].message_id : -1);
        if (name === 'currentmessageid') return String(currentMsgId);
        return full;
      }).trim();
    }
    if (raw.indexOf('{{') >= 0) return messages;
    if (raw === '-1') return tail();
    const asMessageId = value => value < 0 ? messages.at(value)?.message_id : value;
    const sliceByRange = function(startValue, endValue){
      const start = asMessageId(startValue);
      const end = asMessageId(endValue);
      if (start === undefined || end === undefined || start > end) return [];
      return messages.filter(function(m){ return m.message_id >= start && m.message_id <= end; });
    };
    const rangeMatch = raw.match(/^(-?\\d+)\\s*-\\s*(-?\\d+)$/);
    if (rangeMatch) {
      return sliceByRange(Number(rangeMatch[1]), Number(rangeMatch[2]));
    }
    // Open-ended ranges such as '0-' or '-5-' run through the newest floor.
    const openEndMatch = raw.match(/^(-?\\d+)\\s*-\\s*$/);
    if (openEndMatch) {
      const lastId = messages.length > 0 ? messages[messages.length - 1].message_id : undefined;
      if (lastId === undefined) return [];
      return sliceByRange(Number(openEndMatch[1]), lastId);
    }
    const num = Number(raw);
    if (!Number.isNaN(num)) {
      if (num < 0) {
        const idx = messages.length + num;
        return idx >= 0 && idx < messages.length ? [messages[idx]] : [];
      }
      const found = messages.find(function(m){ return m.message_id === num; });
      return found ? [found] : [];
    }
    return messages;
  }

  // Floor text/hide/swipe edits and floor creation/deletion live in the host: the true chat is
  // derived from the JSONL story log, never from sandbox memory. This bridge mirrors the
  // worldbook request/response pattern so scripts still get a promise they can await.
  function requestMessageMutation(ops){
    if (!Array.isArray(ops) || ops.length === 0) return Promise.resolve([]);
    // The prose beautifier runs in an isolated (cross-origin) iframe with no host bridge; fail fast
    // instead of leaving the script waiting on the 15s fallback timer.
    if (${Boolean(opts.liteProseMode)}) {
      console.warn('[TavernHelper] \u6B63\u6587\u7F8E\u5316\u6C99\u7BB1\u4E0D\u652F\u6301\u697C\u5C42\u5199\u56DE\uFF0C\u8BF7\u6539\u5728\u5361\u7247\u811A\u672C\u4E2D\u8C03\u7528\u3002');
      return Promise.resolve(ops.map(function(){ return { ok: false, reason: 'no-host' }; }));
    }
    if (!window.parent || window.parent === window) {
      console.warn('[TavernHelper] \u697C\u5C42\u5199\u56DE\u4E0D\u53EF\u7528\uFF1A\u5F53\u524D iframe \u6CA1\u6709\u5BBF\u4E3B\u6865\u63A5\u3002');
      return Promise.resolve(ops.map(function(){ return { ok: false, reason: 'no-host' }; }));
    }
    return new Promise(function(resolve){
      const reqId = 'msg-' + (++msgReqSeq) + '-' + Date.now();
      // Never reject: a timeout in a decorative iframe must not break the card script.
      const timer = setTimeout(function(){
        PENDING_MSG_REQS.delete(reqId);
        console.warn('[TavernHelper] \u697C\u5C42\u5199\u56DE\u8D85\u65F6\uFF0C\u5BBF\u4E3B\u672A\u54CD\u5E94\u3002');
        resolve(ops.map(function(){ return { ok: false, reason: 'timeout' }; }));
      }, 15000);
      PENDING_MSG_REQS.set(reqId, {
        resolve: function(results){
          clearTimeout(timer);
          PENDING_MSG_REQS.delete(reqId);
          resolve(Array.isArray(results) ? results : []);
        },
      });
      try {
        window.parent.postMessage({ widgetId: WID, type: 'tavern:mutateMessages', requestId: reqId, ops: ops }, '*');
      } catch(e){
        clearTimeout(timer);
        PENDING_MSG_REQS.delete(reqId);
        console.warn('[TavernHelper] \u697C\u5C42\u5199\u56DE\u4E0D\u53EF\u7528\uFF1A' + String(e));
        resolve(ops.map(function(){ return { ok: false, reason: 'no-host' }; }));
      }
    });
  }

  function setChatMessages(messages, options){
    const ops = [];
    if (Array.isArray(messages)) {
      // Check the entire batch before sending even a greeting selection or a stat write.
      for (const item of messages) {
        if (!item || (!item.data?.stat_data && !Array.isArray(item.swipes_data))) continue;
        requireWritableMessage({ type: 'message', message_id: item.message_id, swipe_id: item.swipe_id });
        if (Array.isArray(item.swipes_data)) {
          const { row, fromHost } = resolveMessage(item.message_id);
          const vars = messageVariables(row, fromHost);
          if (item.swipes_data.some((data, i) => i !== (row.swipe_id ?? 0) && JSON.stringify(data ?? {}) !== JSON.stringify(vars[i] ?? {}))) {
            throw new Error('Only the current swipe can update MVU variables');
          }
        }
      }
      for (let i = 0; i < messages.length; i++){
        const item = messages[i];
        if (!item || typeof item !== 'object') continue;
        const hasVariables = item.data?.stat_data !== undefined || Array.isArray(item.swipes_data);
        if (item.message_id === 0 && typeof item.swipe_id === 'number' && !hasVariables) {
          try {
            window.parent.postMessage({ widgetId: WID, type: 'tavern:selectGreeting', index: item.swipe_id }, '*');
          } catch(e){}
        }
        let data = item.data;
        if (Array.isArray(item.swipes_data)) {
          const { row, fromHost } = resolveMessage(item.message_id);
          const swipe = row.swipe_id ?? 0;
          const before = messageVariables(row, fromHost)[swipe] ?? {};
          const supplied = item.swipes_data[swipe];
          if (supplied && (!data || JSON.stringify(supplied) !== JSON.stringify(before))) data = supplied;
        }
        if (data?.stat_data && typeof data.stat_data === 'object') {
          replaceVariables(data, { type: 'message', message_id: item.message_id, swipe_id: item.swipe_id });
        }
        if (typeof item.message !== 'string' || item.message_id === undefined || item.message_id === null) continue;
        let current;
        let resolvedId;
        try {
          const resolved = resolveMessage(item.message_id);
          const vars = messageVariables(resolved.row, resolved.fromHost)[resolved.row.swipe_id ?? 0] ?? {};
          current = typeof resolved.row.mes === 'string' ? resolved.row.mes : (typeof resolved.row.message === 'string' ? resolved.row.message : String(vars.message ?? ''));
          resolvedId = resolved.fromHost ? resolved.rows.indexOf(resolved.row) : resolved.row.message_id;
        } catch(e){
          continue;
        }
        if (typeof resolvedId !== 'number' || !Number.isInteger(resolvedId) || resolvedId < 0) continue;
        if (item.message !== current) {
          ops.push({ kind: 'edit', message_id: resolvedId, message: item.message });
        }
      }
    }
    if (ops.length === 0) return Promise.resolve();
    return requestMessageMutation(ops).then(function(results){
      warnMutationFailures('setChatMessages', results);
      return undefined;
    });
  }

  function warnMutationFailures(label, results){
    if (!Array.isArray(results)) return;
    for (let i = 0; i < results.length; i++){
      const res = results[i];
      if (res && res.ok === false && res.reason && res.reason !== 'timeout' && res.reason !== 'no-host') {
        console.warn('[TavernHelper] ' + label + ' \u672A\u751F\u6548\uFF1A' + res.reason);
      }
    }
  }

  function createChatMessages(messages, options){
    const ops = [];
    if (Array.isArray(messages)) {
      for (const item of messages) {
        if (!item || typeof item !== 'object') continue;
        if (typeof item.message !== 'string') continue;
        const role = item.role === 'user' ? 'user' : item.role === 'assistant' ? 'assistant' : 'system';
        if (role === 'user') STAGED_INPUT = item.message;
        ops.push({ kind: 'create', role: role, message: item.message });
      }
    }
    if (ops.length === 0) return Promise.resolve();
    return requestMessageMutation(ops).then(function(results){
      warnMutationFailures('createChatMessages', results);
      return undefined;
    });
  }

  function deleteChatMessages(ids, options){
    const list = (Array.isArray(ids) ? ids : [ids])
      .map(function(value){
        const num = Number(value);
        if (!Number.isInteger(num)) return NaN;
        if (num < 0) {
          try {
            const resolved = resolveMessage(num);
            return resolved.fromHost ? resolved.rows.indexOf(resolved.row) : resolved.row.message_id;
          } catch(e) {
            return num;
          }
        }
        return num;
      })
      .filter(function(value){ return Number.isInteger(value); });
    if (list.length === 0) return Promise.resolve();
    return requestMessageMutation([{ kind: 'delete', message_ids: list }]).then(function(results){
      warnMutationFailures('deleteChatMessages', results);
      return undefined;
    });
  }

  function rotateChatMessages(){
    console.warn('[TavernHelper] rotateChatMessages \u672A\u652F\u6301\uFF1ATavernInAGY \u7684\u697C\u5C42\u987A\u5E8F\u7531 JSONL \u6545\u4E8B\u65E5\u5FD7\u51B3\u5B9A\u3002');
    return Promise.resolve();
  }

  function substitudeMacros(text){
    const raw = String(text ?? '');
    const lastMsg = CHAT.length > 0 ? String(CHAT[CHAT.length - 1].message || '') : '';
    return raw.replace(/\\{\\{([^{}]+)\\}\\}/g, function(full, inner){
      const key = String(inner || '').trim();
      const lower = key.toLowerCase();
      if (lower === 'char') return CHAR;
      if (lower === 'user') return USER;
      if (lower === 'lastmessageid') return String(getLastMessageId());
      if (lower === 'currentmessageid') return String(CURRENT_ID);
      if (lower === 'lastmessage' || lower === 'lastcharmessage') return lastMsg;
      if (lower === 'newline') return '\\n';
      const getVarMatch = key.match(/^(?:getvar|getglobalvar|get_message_variable|get_chat_variable)::(.*)$/i);
      if (getVarMatch) {
        const val = getVariable(getVarMatch[1].trim(), '');
        if (val === undefined || val === null) return '';
        return typeof val === 'object' ? JSON.stringify(val) : String(val);
      }
      return full;
    });
  }
  const substituteMacros = substitudeMacros;

  function splitSlashPipeline(raw){
    const segments = [];
    let buf = '';
    let quote = '';
    let piped = false;
    for (let i = 0; i < raw.length; i++){
      const ch = raw[i];
      if (quote) {
        if (ch === '\\\\' && i + 1 < raw.length) {
          buf += ch + raw[++i];
          continue;
        }
        if (ch === quote) quote = '';
        buf += ch;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        buf += ch;
        continue;
      }
      if (ch === '|') {
        const isDouble = raw[i + 1] === '|';
        const trimmed = buf.trim();
        if (trimmed) segments.push({ text: trimmed, piped: piped });
        buf = '';
        piped = !isDouble;
        if (isDouble) i++;
        continue;
      }
      buf += ch;
    }
    const tail = buf.trim();
    if (tail) segments.push({ text: tail, piped: piped });
    return segments;
  }
  function parseSlashArgs(rest){
    const named = Object.create(null);
    let idx = 0;
    const len = rest.length;
    while (idx < len) {
      while (idx < len && /\\s/.test(rest[idx])) idx++;
      if (idx >= len) break;
      const m = rest.slice(idx).match(/^([a-zA-Z_][a-zA-Z0-9_-]*)=/);
      if (!m) break;
      const key = m[1].toLowerCase();
      idx += m[0].length;
      let val = '';
      if (idx < len && (rest[idx] === '"' || rest[idx] === "'")) {
        const q = rest[idx++];
        while (idx < len && rest[idx] !== q) {
          if (rest[idx] === '\\\\' && idx + 1 < len) {
            val += rest[idx + 1];
            idx += 2;
          } else {
            val += rest[idx++];
          }
        }
        if (idx < len && rest[idx] === q) idx++;
      } else {
        const start = idx;
        while (idx < len && !/\\s/.test(rest[idx])) idx++;
        val = rest.slice(start, idx);
      }
      named[key] = val;
    }
    while (idx < len && /\\s/.test(rest[idx])) idx++;
    const rawPos = rest.slice(idx).trim();
    const hasPositional = rawPos.length > 0;
    let positional = rawPos;
    if ((positional.startsWith('"') && positional.endsWith('"')) || (positional.startsWith("'") && positional.endsWith("'"))) {
      if (positional.length >= 2) positional = positional.slice(1, -1);
    }
    return { named: named, positional: positional, hasPositional: hasPositional };
  }
  function readWorldbookEntryField(entry, fieldName){
    const f = String(fieldName || 'content').toLowerCase();
    if (f === 'content') return typeof entry.content === 'string' ? entry.content : '';
    if (f === 'comment' || f === 'name') return String(entry.comment ?? entry.name ?? '');
    if (f === 'key' || f === 'keys') return Array.isArray(entry.keys) ? entry.keys.join(', ') : String(entry.keys ?? '');
    if (f === 'keysecondary' || f === 'secondary_keys') return Array.isArray(entry.secondary_keys) ? entry.secondary_keys.join(', ') : '';
    if (f === 'disable' || f === 'disabled') return String(Boolean(entry.disable ?? !entry.enabled));
    if (f === 'enabled') return String(Boolean(entry.enabled ?? !entry.disable));
    if (f === 'constant') return String(Boolean(entry.constant));
    if (f === 'selective') return String(Boolean(entry.selective));
    if (f === 'order') return String(entry.order ?? 100);
    if (f === 'depth') return String(entry.depth ?? 4);
    if (f === 'position') return String(entry.position ?? '');
    if (f === 'uid') return String(entry.uid ?? '');
    const v = entry[fieldName] !== undefined ? entry[fieldName] : entry[f];
    if (v === undefined || v === null) return '';
    return typeof v === 'object' ? JSON.stringify(v) : String(v);
  }
  function writeWorldbookEntryField(entry, fieldName, rawValue){
    const f = String(fieldName || 'content').toLowerCase();
    const s = String(rawValue ?? '');
    const toBool = function(x){
      const low = String(x).trim().toLowerCase();
      return low === 'true' || low === '1' || low === 'yes' || low === 'on';
    };
    if (f === 'content') { entry.content = s; return s; }
    if (f === 'comment' || f === 'name') { entry.comment = s; entry.name = s; return s; }
    if (f === 'key' || f === 'keys') {
      const arr = s ? s.split(',').map(function(k){ return k.trim(); }).filter(Boolean) : [];
      entry.keys = arr;
      if (entry.strategy && typeof entry.strategy === 'object') entry.strategy.keys = arr;
      return arr.join(', ');
    }
    if (f === 'keysecondary' || f === 'secondary_keys') {
      const arr = s ? s.split(',').map(function(k){ return k.trim(); }).filter(Boolean) : [];
      entry.secondary_keys = arr;
      if (entry.strategy && entry.strategy.keys_secondary) entry.strategy.keys_secondary.keys = arr;
      return arr.join(', ');
    }
    if (f === 'disable' || f === 'disabled') {
      const b = toBool(s);
      entry.disable = b;
      entry.enabled = !b;
      return String(b);
    }
    if (f === 'enabled') {
      const b = toBool(s);
      entry.enabled = b;
      entry.disable = !b;
      return String(b);
    }
    if (f === 'constant') {
      const b = toBool(s);
      entry.constant = b;
      entry.selective = !b;
      if (entry.strategy && typeof entry.strategy === 'object') entry.strategy.type = b ? 'constant' : 'selective';
      return String(b);
    }
    if (f === 'selective') {
      const b = toBool(s);
      entry.selective = b;
      return String(b);
    }
    if (f === 'order' || f === 'depth') {
      const num = Number(s);
      if (!Number.isNaN(num)) entry[f] = num;
      return String(entry[f]);
    }
    entry[fieldName] = s;
    return s;
  }

  async function triggerSlash(cmd){
    const raw = String(cmd || '').trim();
    if (!raw) return '';
    const segments = splitSlashPipeline(raw);
    let lastResult = '';
    const forwarded = [];
    let hasSendCommand = false;
    for (let i = 0; i < segments.length; i++){
      const seg = segments[i];
      const part = seg.text.replace(/\\{\\{pipe\\}\\}/gi, lastResult);
      const setVarNamed = part.match(/^\\/setvar\\s+key=([^\\s]+)\\s+([\\s\\S]+)$/i);
      const setVarSimple = !setVarNamed && part.match(/^\\/setvar\\s+([^\\s=]+)\\s+([\\s\\S]+)$/i);
      if (setVarNamed || setVarSimple) {
        const m = setVarNamed || setVarSimple;
        const k = m[1].replace(/^["']|["']$/g, '');
        const vRaw = substitudeMacros(m[2].trim());
        const num = Number(vRaw);
        const val = (vRaw !== '' && !Number.isNaN(num) && /^-?\\d+(?:\\.\\d+)?$/.test(vRaw)) ? num : vRaw;
        insertOrAssignVariables(k, val);
        lastResult = String(val);
        continue;
      }
      const addVarMatch = part.match(/^\\/addvar\\s+(?:key=)?([^\\s]+)\\s+([\\s\\S]+)$/i);
      if (addVarMatch) {
        const k = addVarMatch[1].replace(/^["']|["']$/g, '');
        const delta = Number(substitudeMacros(addVarMatch[2].trim()));
        const prev = Number(getVariable(k, 0)) || 0;
        const nextVal = Number.isNaN(delta) ? prev : prev + delta;
        insertOrAssignVariables(k, nextVal);
        lastResult = String(nextVal);
        continue;
      }
      const getVarMatch = part.match(/^\\/getvar\\s+(?:key=)?([^\\s]+)$/i);
      if (getVarMatch) {
        const k = getVarMatch[1].replace(/^["']|["']$/g, '');
        const val = getVariable(k, '');
        lastResult = val == null ? '' : (typeof val === 'object' ? JSON.stringify(val) : String(val));
        continue;
      }
      const echoMatch = part.match(/^\\/echo(?:\\s+([\\s\\S]+))?$/i);
      if (echoMatch) {
        const msgText = substitudeMacros((echoMatch[1] !== undefined ? echoMatch[1].trim() : (seg.piped ? lastResult : '')));
        if (window.toastr && typeof window.toastr.info === 'function') window.toastr.info(msgText);
        lastResult = msgText;
        continue;
      }
      if (/^\\/(?:getcharbook|getchatbook)\\b/i.test(part)) {
        lastResult = resolveWorldbookName('');
        continue;
      }
      const findEntryMatch = part.match(/^\\/findentry(?:\\s+([\\s\\S]*))?$/i);
      if (findEntryMatch) {
        const parsed = parseSlashArgs(substitudeMacros(findEntryMatch[1] || ''));
        const book = resolveWorldbookName(parsed.named.file || parsed.named.book || '');
        const field = (parsed.named.field || 'comment').toLowerCase();
        const fuzzy = String(parsed.named.fuzzy || '').toLowerCase() === 'true';
        const query = (parsed.positional || (seg.piped ? lastResult : '')).trim();
        try {
          const entries = await getWorldbook(book);
          const qLow = query.toLowerCase();
          const hit = entries.find(function(e){
            if (field === 'key' || field === 'keys') {
              const arr = Array.isArray(e.keys) ? e.keys : [];
              return arr.some(function(k){
                const kl = String(k).toLowerCase();
                return fuzzy ? kl.includes(qLow) : kl === qLow;
              });
            }
            const v = readWorldbookEntryField(e, field);
            return fuzzy ? v.toLowerCase().includes(qLow) : v === query || v.toLowerCase() === qLow;
          });
          lastResult = hit ? String(hit.uid) : '';
        } catch {
          lastResult = '';
        }
        continue;
      }
      const getEntryMatch = part.match(/^\\/getentryfield(?:\\s+([\\s\\S]*))?$/i);
      if (getEntryMatch) {
        const parsed = parseSlashArgs(substitudeMacros(getEntryMatch[1] || ''));
        const book = resolveWorldbookName(parsed.named.file || parsed.named.book || '');
        const field = parsed.named.field || 'content';
        const uid = String(parsed.named.uid || parsed.positional || (seg.piped ? lastResult : '')).trim();
        try {
          const entries = await getWorldbook(book);
          const hit = entries.find(function(e){ return String(e.uid) === uid; });
          lastResult = hit ? readWorldbookEntryField(hit, field) : '';
        } catch {
          lastResult = '';
        }
        continue;
      }
      const setEntryMatch = part.match(/^\\/setentryfield(?:\\s+([\\s\\S]*))?$/i);
      if (setEntryMatch) {
        const usedPipeMacro = /\\{\\{pipe\\}\\}/i.test(seg.text);
        const parsed = parseSlashArgs(substitudeMacros(setEntryMatch[1] || ''));
        const book = resolveWorldbookName(parsed.named.file || parsed.named.book || '');
        const field = parsed.named.field || 'content';
        let uid = parsed.named.uid ? String(parsed.named.uid).trim() : '';
        const hasExplicitVal = parsed.named.value !== undefined || parsed.hasPositional;
        let value = parsed.named.value !== undefined ? parsed.named.value : parsed.positional;
        if (!uid && value) {
          const splitUid = value.match(/^([^\\s]+)(?:\\s+([\\s\\S]*))?$/);
          if (splitUid) {
            uid = splitUid[1];
            value = splitUid[2] !== undefined ? splitUid[2] : (seg.piped && !usedPipeMacro ? lastResult : '');
          }
        } else if (!hasExplicitVal && seg.piped && !usedPipeMacro) {
          value = lastResult;
        }
        try {
          const entries = await getWorldbook(book);
          const hit = entries.find(function(e){ return String(e.uid) === uid; });
          if (hit) {
            lastResult = writeWorldbookEntryField(hit, field, value);
            await replaceWorldbook(book, entries);
          } else {
            lastResult = '';
          }
        } catch {
          lastResult = '';
        }
        continue;
      }
      const createEntryMatch = part.match(/^\\/createentry(?:\\s+([\\s\\S]*))?$/i);
      if (createEntryMatch) {
        const parsed = parseSlashArgs(substitudeMacros(createEntryMatch[1] || ''));
        const book = resolveWorldbookName(parsed.named.file || parsed.named.book || '');
        const keyStr = parsed.named.key || parsed.named.keys || '';
        const keysArr = keyStr ? keyStr.split(',').map(function(k){ return k.trim(); }).filter(Boolean) : [];
        const comment = parsed.named.comment || parsed.named.name || keysArr[0] || '';
        const content = parsed.positional || (seg.piped ? lastResult : '');
        try {
          const res = await createWorldbookEntries(book, [{ name: comment, comment: comment, keys: keysArr, content: content }]);
          lastResult = res && res.new_entries && res.new_entries[0] ? String(res.new_entries[0].uid) : '';
        } catch {
          lastResult = '';
        }
        continue;
      }
      const setInputMatch = part.match(/^\\/setinput\\s+([\\s\\S]+)$/i);
      if (setInputMatch) STAGED_INPUT = substitudeMacros(setInputMatch[1].trim());
      if (/^\\/(?:send|sendas)\\b/i.test(part)) {
        hasSendCommand = true;
      } else if (/^\\/trigger\\b/i.test(part) && hasSendCommand) {
        // Our /send already triggers generation; swallow trailing /trigger in the same chain cleanly.
        continue;
      } else if (/^\\/trigger\\b/i.test(part)) {
        // SillyTavern's /trigger sends whatever is currently in the composer. Card scripts almost
        // always reach here right after createChatMessages(), /setinput, or #send_textarea.value = ...
        let staged = String(STAGED_INPUT || '');
        if (!staged.trim()) {
          try {
            const hostInput =
              window.parent &&
              window.parent !== window &&
              window.parent.document &&
              typeof window.parent.document.getElementById === 'function'
                ? window.parent.document.getElementById('send_textarea')
                : null;
            if (hostInput && typeof hostInput.value === 'string' && hostInput.value.trim()) {
              staged = hostInput.value;
            }
          } catch {}
        }
        if (!staged.trim()) {
          console.warn('[TavernSlash] /trigger \u9700\u8981\u5148\u7528 createChatMessages \u6216 /setinput \u63D0\u4F9B\u8F93\u5165\u6587\u672C\u3002');
          continue;
        }
        const waitForReply = /\\bawait\\s*=\\s*true\\b/i.test(part);
        if (waitForReply) console.warn('[TavernSlash] /trigger await=true \u6682\u65E0\u6CD5\u7B49\u5F85\u751F\u6210\u7ED3\u675F\uFF0C\u5DF2\u6309\u975E\u7B49\u5F85\u65B9\u5F0F\u53D1\u9001\u3002');
        // A preceding /setinput would win the host's first-match dispatch, so fold it into this send.
        for (let f = forwarded.length - 1; f >= 0; f--){
          if (/^\\/setinput\\b/i.test(forwarded[f])) forwarded.splice(f, 1);
        }
        forwarded.push('/send ' + staged);
        clearVirtualComposerInput();
        hasSendCommand = true;
        continue;
      }
      if (part.startsWith('/') && !/^\\/(?:send|sendas|setinput|swipes-go|trigger)\\b/i.test(part)) {
        console.warn('[TavernSlash] Unsupported slash command:', part);
      }
      forwarded.push(part);
    }
    if (forwarded.length > 0) {
      try {
        window.parent.postMessage({ widgetId: WID, type: 'tavern:slash', cmd: forwarded.join(' || ') }, '*');
      } catch(e){}
    }
    return lastResult;
  }
  function parseSandboxRegex(rawPattern){
    if (!rawPattern) return null;
    const trimmed = String(rawPattern).trim();
    if (!trimmed) return null;
    const m = trimmed.match(/^\\/([\\s\\S]+)\\/([gimsuyd]*)$/);
    try {
      return m ? new RegExp(m[1], m[2]) : new RegExp(trimmed, 'g');
    } catch {
      return null;
    }
  }
  const regex_placement = {
    MD_DISPLAY: 0,
    USER_INPUT: 1,
    AI_OUTPUT: 2,
    SLASH_COMMAND: 3,
    WORLD_INFO: 5,
    REASONING: 6,
  };
  function resolveRegexPlacement(placement){
    if (typeof placement === 'number' && !Number.isNaN(placement)) return placement;
    if (typeof placement === 'string') {
      const k = placement.trim().toUpperCase();
      if (Object.prototype.hasOwnProperty.call(regex_placement, k)) return regex_placement[k];
      const num = Number(k);
      if (!Number.isNaN(num)) return num;
    }
    return regex_placement.AI_OUTPUT;
  }
  function formatAsTavernRegexedString(str, placement, viewOrOption, maybeOption){
    let out = String(str ?? '');
    if (!out || !Array.isArray(REGEX_SCRIPTS) || REGEX_SCRIPTS.length === 0) return out;
    const targetPlacement = resolveRegexPlacement(placement);
    const option = (typeof viewOrOption === 'object' && viewOrOption !== null)
      ? viewOrOption
      : (typeof maybeOption === 'object' && maybeOption !== null ? maybeOption : {});
    const isPrompt = typeof viewOrOption === 'string'
      ? viewOrOption.trim().toLowerCase() === 'prompt'
      : Boolean(option.is_prompt);
    const depth = typeof option.depth === 'number' ? option.depth : 0;
    for (let i = 0; i < REGEX_SCRIPTS.length; i++){
      const sc = REGEX_SCRIPTS[i];
      if (!sc || sc.disabled || !sc.findRegex) continue;
      if (Array.isArray(sc.placement) && sc.placement.length > 0 && sc.placement.indexOf(targetPlacement) === -1) continue;
      if (!isPrompt && sc.promptOnly && !sc.markdownOnly) continue;
      if (isPrompt && sc.markdownOnly && !sc.promptOnly) continue;
      if (typeof sc.minDepth === 'number' && depth < sc.minDepth) continue;
      if (typeof sc.maxDepth === 'number' && depth > sc.maxDepth) continue;
      const re = parseSandboxRegex(sc.findRegex);
      if (!re) continue;
      const rawReplace = String(sc.replaceString ?? '');
      const trims = Array.isArray(sc.trimStrings) ? sc.trimStrings : [];
      try {
        out = out.replace(re, function(){
          const args = Array.prototype.slice.call(arguments);
          let matched = String(args[0] ?? '');
          for (let t = 0; t < trims.length; t++){
            if (trims[t]) matched = matched.split(trims[t]).join('');
          }
          let rep = rawReplace.split('{{match}}').join(matched);
          rep = rep.replace(/\\$(\\d+)/g, function(full, gIdx){
            const idx = Number(gIdx);
            if (idx === 0) return matched;
            const val = args[idx];
            return typeof val === 'string' ? val : '';
          });
          return substitudeMacros(rep);
        });
      } catch(e){
        reportScriptError('formatAsTavernRegexedString', e);
      }
    }
    return out;
  }

  function resolveWorldbookName(name){
    const target = String(name || '').trim();
    if (target) return target;
    if (CHAR_WORLDBOOK_NAME) return CHAR_WORLDBOOK_NAME;
    return WORLDBOOK_NAMES.length > 0 ? WORLDBOOK_NAMES[0] : '';
  }
  function normalizeWorldbookEntryInput(raw, fallbackUid){
    const obj = (raw && typeof raw === 'object') ? cloneDeep(raw) : {};
    const uid = obj.uid !== undefined && obj.uid !== null && String(obj.uid) !== '' ? obj.uid : String(fallbackUid);
    const name = typeof obj.name === 'string' ? obj.name : (typeof obj.comment === 'string' ? obj.comment : '');
    const comment = typeof obj.comment === 'string' ? obj.comment : name;
    const enabled = typeof obj.enabled === 'boolean' ? obj.enabled : (typeof obj.disable === 'boolean' ? !obj.disable : true);
    const stratKeys = obj.strategy && Array.isArray(obj.strategy.keys) ? obj.strategy.keys : null;
    const keys = Array.isArray(obj.keys) ? obj.keys.map(String) : (stratKeys ? stratKeys.map(String) : []);
    const stratSec = obj.strategy && obj.strategy.keys_secondary && Array.isArray(obj.strategy.keys_secondary.keys) ? obj.strategy.keys_secondary.keys : null;
    const secondaryKeys = Array.isArray(obj.secondary_keys) ? obj.secondary_keys.map(String) : (stratSec ? stratSec.map(String) : []);
    const constant = typeof obj.constant === 'boolean' ? obj.constant : (obj.strategy && obj.strategy.type === 'constant');
    return Object.assign({}, obj, {
      uid: uid,
      name: name,
      comment: comment,
      enabled: enabled,
      disable: !enabled,
      content: typeof obj.content === 'string' ? obj.content : '',
      keys: keys,
      secondary_keys: secondaryKeys,
      constant: Boolean(constant),
      selective: obj.selective !== undefined ? Boolean(obj.selective) : !constant,
      order: typeof obj.order === 'number' ? obj.order : 100,
      strategy: Object.assign({ type: constant ? 'constant' : 'selective', keys: keys, keys_secondary: { logic: 'and_any', keys: secondaryKeys } }, obj.strategy || {}),
    });
  }
  function getWorldbookNames(){
    return WORLDBOOK_NAMES.slice();
  }
  function getCharWorldbookNames(){
    const primary = CHAR_WORLDBOOK_NAME || null;
    const additional = WORLDBOOK_NAMES.filter(function(n){ return n !== primary; });
    return { primary: primary, additional: additional };
  }
  function getCharLorebooks(){
    return getCharWorldbookNames();
  }
  function getCurrentCharPrimaryLorebook(){
    return CHAR_WORLDBOOK_NAME || null;
  }
  let controlReqSeq = 0;
  const PENDING_CONTROL_REQS = new Map();
  function requestHelperControl(op, payload){
    if (!window.parent || window.parent === window) {
      return Promise.reject(new Error('Helper control host bridge unavailable: ' + op));
    }
    return new Promise(function(resolve, reject){
      const reqId = 'hc-' + (++controlReqSeq) + '-' + Date.now();
      const timer = setTimeout(function(){
        PENDING_CONTROL_REQS.delete(reqId);
        reject(new Error('Timed out waiting for helper control op: ' + op));
      }, 15000);
      PENDING_CONTROL_REQS.set(reqId, function(res){
        clearTimeout(timer);
        if (res && res.ok) resolve(res.data || {});
        else reject(new Error((res && res.error) || ('Helper control op failed: ' + op)));
      });
      try {
        window.parent.postMessage({
          widgetId: WID,
          type: 'tavern:helperControl',
          requestId: reqId,
          op: op,
          payload: payload || {},
        }, '*');
      } catch(e){
        clearTimeout(timer);
        PENDING_CONTROL_REQS.delete(reqId);
        reject(e);
      }
    });
  }

  // --- Worldbook creation / deletion / rebinding ---
  async function createWorldbook(name, entries){
    const target = String(name || '').trim();
    if (!target) return false;
    const data = await requestHelperControl('worldbookCreate', {
      name: target,
      entries: Array.isArray(entries) ? entries : undefined,
    });
    if (Array.isArray(data.worldbookNames)) WORLDBOOK_NAMES = data.worldbookNames.slice();
    if (data.created) {
      WORLDBOOK_CACHE.set(target, Array.isArray(entries) ? cloneDeep(entries) : []);
    }
    return Boolean(data.created);
  }
  async function deleteWorldbook(name){
    const target = String(name || '').trim();
    if (!target) return false;
    const data = await requestHelperControl('worldbookDelete', { name: target });
    if (Array.isArray(data.worldbookNames)) WORLDBOOK_NAMES = data.worldbookNames.slice();
    if (data.deleted) {
      WORLDBOOK_CACHE.delete(target);
      if (CHAR_WORLDBOOK_NAME === target) CHAR_WORLDBOOK_NAME = null;
    }
    return Boolean(data.deleted);
  }
  async function rebindCharWorldbooks(charOrBooks, maybeBooks){
    const books = (typeof charOrBooks === 'string' && maybeBooks && typeof maybeBooks === 'object')
      ? maybeBooks
      : (charOrBooks && typeof charOrBooks === 'object' ? charOrBooks : {});
    const primary = books.primary === null ? null : (typeof books.primary === 'string' ? books.primary : undefined);
    const additional = Array.isArray(books.additional) ? books.additional.map(String) : undefined;
    const data = await requestHelperControl('worldbookRebind', { primary, additional });
    if ('primary' in data) CHAR_WORLDBOOK_NAME = data.primary || null;
    if (Array.isArray(data.worldbookNames)) WORLDBOOK_NAMES = data.worldbookNames.slice();
  }
  function setCurrentCharLorebooks(books){
    return rebindCharWorldbooks('current', books);
  }

  // --- Tavern Regex control APIs ---
  function isCharacterTavernRegexesEnabled(){
    return true;
  }
  function filterRegexesByEnableState(list, enableState){
    if (enableState === 'enabled') return list.filter(function(r){ return r && r.enabled !== false; });
    if (enableState === 'disabled') return list.filter(function(r){ return r && r.enabled === false; });
    return list;
  }
  async function getTavernRegexes(option){
    const opt = (option && typeof option === 'object') ? option : {};
    const scope = opt.scope || 'all';
    const enableState = opt.enable_state || 'all';
    if (scope === 'global' || scope === 'preset' || scope === 'character') {
      const data = await requestHelperControl('regexGet', { scope: scope });
      const list = Array.isArray(data.regexes) ? data.regexes : [];
      return cloneDeep(filterRegexesByEnableState(list, enableState));
    }
    const results = await Promise.all([
      requestHelperControl('regexGet', { scope: 'global' }).catch(() => ({ regexes: [] })),
      requestHelperControl('regexGet', { scope: 'preset' }).catch(() => ({ regexes: [] })),
      requestHelperControl('regexGet', { scope: 'character' }).catch(() => ({ regexes: [] })),
    ]);
    const merged = []
      .concat(Array.isArray(results[0].regexes) ? results[0].regexes : [])
      .concat(Array.isArray(results[1].regexes) ? results[1].regexes : [])
      .concat(Array.isArray(results[2].regexes) ? results[2].regexes : []);
    return cloneDeep(filterRegexesByEnableState(merged, enableState));
  }
  async function replaceTavernRegexes(regexes, option){
    if (!Array.isArray(regexes)) throw new Error('replaceTavernRegexes requires an array');
    const opt = (option && typeof option === 'object') ? option : {};
    const scope = opt.scope || 'all';
    if (scope === 'global' || scope === 'preset' || scope === 'character') {
      const data = await requestHelperControl('regexReplace', { scope: scope, regexes: regexes });
      return cloneDeep(Array.isArray(data.regexes) ? data.regexes : regexes);
    }
    const grouped = { global: [], preset: [], character: [] };
    for (let i = 0; i < regexes.length; i++) {
      const r = regexes[i];
      if (!r || typeof r !== 'object') continue;
      const sc = r.scope === 'global' || r.scope === 'preset' || r.scope === 'character' ? r.scope : 'character';
      grouped[sc].push(r);
    }
    const saved = [];
    for (const sc of ['global', 'preset', 'character']) {
      if (grouped[sc].length > 0 || regexes.some(function(r){ return r && r.scope === sc; })) {
        const data = await requestHelperControl('regexReplace', { scope: sc, regexes: grouped[sc] });
        if (Array.isArray(data.regexes)) saved.push(...data.regexes);
      }
    }
    return cloneDeep(saved);
  }
  async function updateTavernRegexesWith(updater, option){
    if (typeof updater !== 'function') throw new Error('updateTavernRegexesWith requires an updater function');
    const current = await getTavernRegexes(option);
    const updated = await updater(cloneDeep(current));
    const nextList = Array.isArray(updated) ? updated : current;
    return replaceTavernRegexes(nextList, option);
  }

  // --- Preset control APIs ---
  function getPresetNames(){
    return PRESET_NAMES.slice();
  }
  function getLoadedPresetName(){
    return ACTIVE_PRESET_NAME || '';
  }
  async function getPreset(name){
    const target = String(name || 'in_use').trim() || 'in_use';
    const data = await requestHelperControl('presetGet', { name: target });
    if (!data.found || !data.preset) return null;
    return cloneDeep(data.preset);
  }
  async function replacePreset(name, preset, createIfMissing){
    const target = String(name || 'in_use').trim() || 'in_use';
    if (!preset || typeof preset !== 'object') throw new Error('replacePreset requires a preset object');
    const data = await requestHelperControl('presetReplace', {
      name: target,
      preset: preset,
      createIfMissing: Boolean(createIfMissing),
    });
    if (Array.isArray(data.presetNames)) PRESET_NAMES = data.presetNames.slice();
    return Boolean(data.ok);
  }
  async function updatePresetWith(name, updater){
    if (typeof updater !== 'function') throw new Error('updatePresetWith requires an updater function');
    const target = String(name || 'in_use').trim() || 'in_use';
    const current = await getPreset(target);
    if (!current) return null;
    const draft = cloneDeep(current);
    const updated = await updater(draft);
    const nextObj = (updated && typeof updated === 'object') ? updated : draft;
    await replacePreset(target, nextObj, false);
    return cloneDeep(nextObj);
  }
  async function createPreset(name, preset){
    const target = String(name || '').trim();
    if (!target || PRESET_NAMES.includes(target)) return false;
    return replacePreset(target, preset || {}, true);
  }
  function createOrReplacePreset(name, preset){
    const target = String(name || '').trim();
    if (!target) return Promise.resolve(false);
    return replacePreset(target, preset || {}, true);
  }
  async function loadPreset(name){
    const target = String(name || '').trim();
    if (!target) return false;
    const data = await requestHelperControl('presetLoad', { name: target });
    if (data.ok && typeof data.name === 'string') ACTIVE_PRESET_NAME = data.name;
    return Boolean(data.ok);
  }
  async function deletePreset(name){
    const target = String(name || '').trim();
    if (!target) return false;
    const data = await requestHelperControl('presetDelete', { name: target });
    if (Array.isArray(data.presetNames)) PRESET_NAMES = data.presetNames.slice();
    if (data.ok && ACTIVE_PRESET_NAME === target) ACTIVE_PRESET_NAME = '';
    return Boolean(data.ok);
  }
  async function renamePreset(oldName, newName){
    const from = String(oldName || '').trim();
    const to = String(newName || '').trim();
    if (!from || !to) return false;
    const data = await requestHelperControl('presetRename', { oldName: from, newName: to });
    if (Array.isArray(data.presetNames)) PRESET_NAMES = data.presetNames.slice();
    if (data.ok && ACTIVE_PRESET_NAME === from) ACTIVE_PRESET_NAME = to;
    return Boolean(data.ok);
  }
  const REGISTERED_MACRO_LIKES = [];
  function registerMacroLike(regex, replace){
    const entry = { regex, replace };
    REGISTERED_MACRO_LIKES.push(entry);
    return {
      unregister: () => unregisterMacroLike(regex),
    };
  }
  function unregisterMacroLike(regex){
    for (let i = REGISTERED_MACRO_LIKES.length - 1; i >= 0; i--) {
      if (REGISTERED_MACRO_LIKES[i].regex === regex || String(REGISTERED_MACRO_LIKES[i].regex) === String(regex)) {
        REGISTERED_MACRO_LIKES.splice(i, 1);
      }
    }
  }
  function getLorebookSettings(){
    return {
      selected_global_lorebooks: WORLDBOOK_NAMES.slice(),
      scan_depth: 4,
      context_percentage: 25,
      budget_cap: 0,
      min_activations: 0,
      max_depth: 0,
      max_recursion_steps: 2,
      insertion_strategy: 'character_first',
      include_names: true,
      recursive: true,
      case_sensitive: false,
      match_whole_words: false,
      use_group_scoring: false,
      overflow_alert: false,
    };
  }
  function getTavernHelperVersion(){
    return '4.12.2';
  }
  function getTavernVersion(){
    return '1.12.14';
  }
  function getWorldbook(name){
    const target = resolveWorldbookName(name);
    if (!target) return Promise.reject(new Error('Worldbook name is empty'));
    if (WORLDBOOK_CACHE.has(target)) {
      return Promise.resolve(cloneDeep(WORLDBOOK_CACHE.get(target)));
    }
    if (!window.parent || window.parent === window) {
      return Promise.reject(new Error('Worldbook host bridge unavailable: ' + target));
    }
    return new Promise(function(resolve, reject){
      const reqId = 'wb-' + (++wbReqSeq) + '-' + Date.now();
      const timer = setTimeout(function(){
        PENDING_WB_REQS.delete(reqId);
        reject(new Error('Timed out loading worldbook: ' + target));
      }, 12000);
      PENDING_WB_REQS.set(reqId, {
        bookName: target,
        resolve: function(entries, found){
          clearTimeout(timer);
          if (found && Array.isArray(entries)) {
            WORLDBOOK_CACHE.set(target, cloneDeep(entries));
            resolve(cloneDeep(entries));
          } else {
            reject(new Error('Worldbook not found: ' + target));
          }
        },
      });
      try {
        window.parent.postMessage({
          widgetId: WID,
          type: 'tavern:worldbookGet',
          requestId: reqId,
          bookName: target,
        }, '*');
      } catch(e){
        clearTimeout(timer);
        PENDING_WB_REQS.delete(reqId);
        reject(e);
      }
    });
  }
  function replaceWorldbook(name, entries, options){
    const target = resolveWorldbookName(name);
    if (!target) return Promise.reject(new Error('Worldbook name is required'));
    if (!Array.isArray(entries)) {
      return Promise.reject(new Error('replaceWorldbook requires an array of entries'));
    }
    if (!WORLDBOOK_CACHE.has(target)) {
      return Promise.reject(new Error('Worldbook must be loaded via getWorldbook() before replacing: ' + target));
    }
    const prevEntries = WORLDBOOK_CACHE.get(target);
    const allowEmpty = Boolean(options && options.allowEmpty === true);
    if (entries.length === 0 && Array.isArray(prevEntries) && prevEntries.length > 0 && !allowEmpty) {
      return Promise.reject(new Error('Refusing to empty non-empty worldbook "' + target + '" without { allowEmpty: true }'));
    }
    const prevNormalized = Array.isArray(prevEntries)
      ? prevEntries.map(function(e, idx){
          return normalizeWorldbookEntryInput(e, 'wb-prev-' + idx);
        })
      : null;
    const normalized = entries.map(function(e, idx){
      return normalizeWorldbookEntryInput(e, 'wb-' + Date.now() + '-' + idx);
    });
    if (prevNormalized && canonicalJson(prevNormalized) === canonicalJson(normalized)) {
      return Promise.resolve(cloneDeep(normalized));
    }
    WORLDBOOK_CACHE.set(target, cloneDeep(normalized));
    try {
      window.parent.postMessage({
        widgetId: WID,
        type: 'tavern:worldbookReplace',
        bookName: target,
        entries: normalized,
        allowEmpty: allowEmpty,
      }, '*');
    } catch(e){}
    return Promise.resolve(cloneDeep(normalized));
  }
  async function updateWorldbookWith(name, updater){
    const target = resolveWorldbookName(name);
    const current = await getWorldbook(target);
    if (typeof updater !== 'function') return current;
    const next = await updater(current);
    const finalEntries = Array.isArray(next) ? next : current;
    return replaceWorldbook(target, finalEntries);
  }
  async function createWorldbookEntries(name, newEntries){
    const target = resolveWorldbookName(name);
    const current = await getWorldbook(target);
    const added = (Array.isArray(newEntries) ? newEntries : []).map(function(e, idx){
      return normalizeWorldbookEntryInput(e, 'wb-' + Date.now() + '-' + idx + '-' + Math.random().toString(36).slice(2, 6));
    });
    const next = current.concat(added);
    const saved = await replaceWorldbook(target, next);
    return { worldbook: saved, new_entries: cloneDeep(added) };
  }
  async function deleteWorldbookEntries(name, predicateOrUids){
    const target = resolveWorldbookName(name);
    const current = await getWorldbook(target);
    const isFn = typeof predicateOrUids === 'function';
    const uidSet = !isFn && Array.isArray(predicateOrUids) ? new Set(predicateOrUids.map(String)) : null;
    const kept = [];
    const deleted = [];
    for (let i = 0; i < current.length; i++){
      const entry = current[i];
      const shouldDelete = isFn ? Boolean(predicateOrUids(entry)) : (uidSet ? uidSet.has(String(entry.uid)) : false);
      if (shouldDelete) deleted.push(entry);
      else kept.push(entry);
    }
    const saved = await replaceWorldbook(target, kept, { allowEmpty: deleted.length > 0 });
    return { worldbook: saved, deleted_entries: cloneDeep(deleted) };
  }

  window.__TAVERN_SCRIPT_REGISTRY__ = new Map();
  function getScriptId(){ return String(window.__TAVERN_CURRENT_SCRIPT_ID__ || WID); }
  function buttonEvent(id, name){ return 'script_button::' + id + '::' + String(name || ''); }
  function scriptButtons(id){ return cloneDeep(window.__TAVERN_SCRIPT_REGISTRY__.get(id)?.buttons || []); }
  function setButtons(id, buttons, append){
    if (!Array.isArray(buttons)) return;
    const registry = window.__TAVERN_SCRIPT_REGISTRY__;
    const script = registry.get(id) || { id, name: getScriptName(), buttons: [] };
    const next = append ? script.buttons.slice() : [];
    for (const button of buttons) {
      if (button && typeof button.name === 'string' && button.name && (!append || !next.some(b => b.name === button.name))) {
        next.push({ name: button.name, visible: button.visible !== false });
      }
    }
    if (JSON.stringify(script.buttons) === JSON.stringify(next)) return;
    script.buttons = next;
    registry.set(id, script);
    window.parent.postMessage({ widgetId: WID, type: 'tavern:scriptButtonsSync', scriptId: id, buttons: next }, '*');
  }
  function scriptInfo(id){ return String(window.__TAVERN_SCRIPT_REGISTRY__.get(id)?.info ?? ''); }
  function setScriptInfo(id, info){
    const registry = window.__TAVERN_SCRIPT_REGISTRY__;
    const script = registry.get(id) || { id, name: getScriptName(), info: '', buttons: [] };
    const next = info == null ? '' : String(info);
    if (script.info === next) return;
    script.info = next;
    registry.set(id, script);
  }
  window.__tavernGetScriptInfo = scriptInfo;
  window.__tavernReplaceScriptInfo = setScriptInfo;
  window.__tavernGetButtonEvent = buttonEvent;
  window.__tavernGetScriptButtons = scriptButtons;
  window.__tavernReplaceScriptButtons = (id, buttons) => setButtons(id, buttons, false);
  window.__tavernAppendInexistentScriptButtons = (id, buttons) => setButtons(id, buttons, true);
  const getScriptInfo = () => scriptInfo(getScriptId());
  const replaceScriptInfo = info => setScriptInfo(getScriptId(), info);
  const getButtonEvent = name => buttonEvent(getScriptId(), name);
  const getScriptButtons = () => scriptButtons(getScriptId());
  const replaceScriptButtons = buttons => setButtons(getScriptId(), buttons, false);
  const appendInexistentScriptButtons = buttons => setButtons(getScriptId(), buttons, true);
  function getScriptName(){ return String(window.__TAVERN_CURRENT_SCRIPT__ || 'tavern-helper'); }
  function getIframeName(){ return WID; }
  function getCurrentCharacterName(){ return CHAR; }
  function getCharData(){
    return {
      name: CHAR,
      avatar: CHAR_DATA.avatar || CHAR + '.png',
      description: CHAR_DATA.description || '',
      personality: CHAR_DATA.personality || '',
      scenario: CHAR_DATA.scenario || '',
      first_mes: CHAR_DATA.first_mes || '',
      tags: Array.isArray(CHAR_DATA.tags) ? CHAR_DATA.tags.slice() : [],
      data: {
        name: CHAR,
        description: CHAR_DATA.description || '',
        personality: CHAR_DATA.personality || '',
        scenario: CHAR_DATA.scenario || '',
        first_mes: CHAR_DATA.first_mes || '',
        tags: Array.isArray(CHAR_DATA.tags) ? CHAR_DATA.tags.slice() : [],
        extensions: { ...cloneDeep(EXT), world: EXT.world || CHAR_WORLDBOOK_NAME || '' },
      },
    };
  }

  // ---- Script-driven completion (TavernHelper.generate / generateRaw) ----
  // TavernInAGY has no default backend completion channel, so both functions require the card to
  // supply an OpenAI-compatible endpoint via custom_api (opt-in: \u8BBE\u7F6E \u2192 \u5141\u8BB8\u5916\u90E8\u6A21\u578B API \u8F6C\u53D1).
  function pickFirstString(){
    for (let i = 0; i < arguments.length; i++){
      const value = arguments[i];
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
    return '';
  }
  function resolveCustomApi(customApi, params){
    const src = (customApi && typeof customApi === 'object') ? customApi : {};
    const raw = (params && typeof params === 'object') ? params : {};
    return {
      custom_url: pickFirstString(src.apiurl, src.api_url, src.url, src.custom_url, raw.custom_url, raw.reverse_proxy),
      proxy_password: pickFirstString(src.key, src.apiKey, src.api_key, src.password, src.proxy_password, raw.proxy_password),
      model: pickFirstString(src.model, raw.model),
    };
  }
  function generationHistory(maxHistory){
    let rows = [];
    try { rows = getChatMessages('0-{{lastMessageId}}'); } catch(e){ rows = []; }
    const limit = typeof maxHistory === 'number' && maxHistory >= 0 ? Math.floor(maxHistory) : rows.length;
    const selected = limit >= rows.length ? rows : rows.slice(rows.length - limit);
    const out = [];
    for (let i = 0; i < selected.length; i++){
      const row = selected[i];
      const content = typeof row.message === 'string' ? row.message : '';
      if (!content) continue;
      out.push({ role: row.role === 'user' ? 'user' : row.role === 'system' ? 'system' : 'assistant', content: content });
    }
    return out;
  }
  function buildGenerationMessages(params){
    const ordered = Array.isArray(params.ordered_prompts) ? params.ordered_prompts : null;
    const out = [];
    const push = function(role, content){
      const text = substitudeMacros(String(content == null ? '' : content));
      if (!text) return;
      out.push({ role: role === 'user' || role === 'assistant' ? role : 'system', content: text });
    };
    if (!ordered || ordered.length === 0){
      if (typeof params.user_input === 'string' && params.user_input.trim()) {
        push('user', params.user_input);
      } else {
        const history = generationHistory(params.max_chat_history);
        for (let i = 0; i < history.length; i++) out.push(history[i]);
      }
      return out;
    }
    for (let i = 0; i < ordered.length; i++){
      const item = ordered[i];
      if (typeof item === 'string'){
        const key = item.trim().toLowerCase();
        if (key === 'chat_history') {
          const history = generationHistory(params.max_chat_history);
          for (let h = 0; h < history.length; h++) out.push(history[h]);
        } else if (key === 'user_input') {
          push('user', params.user_input);
        } else if (key === 'char_description') {
          push('system', CHAR_DATA.description);
        } else if (key === 'char_personality') {
          push('system', CHAR_DATA.personality);
        } else if (key === 'scenario') {
          push('system', CHAR_DATA.scenario);
        } else if (key === 'world_info_before' || key === 'world_info_after' || key === 'persona_description' || key === 'dialogue_examples') {
          // Not assembled here: TavernInAGY injects world info through its own prompt pipeline.
        } else {
          console.warn('[TavernHelper] generate: \u672A\u652F\u6301\u7684 ordered_prompts \u6807\u8BC6 ' + item);
        }
        continue;
      }
      if (item && typeof item === 'object' && typeof item.content === 'string') push(item.role, item.content);
    }
    return out;
  }
  async function runScriptGeneration(params, isRaw){
    const request = (params && typeof params === 'object') ? params : {};
    const generationId = pickFirstString(request.generation_id) || ('gen-' + Date.now());
    const api = resolveCustomApi(request.custom_api, request);
    const label = isRaw ? 'generateRaw' : 'generate';
    if (!api.custom_url) {
      const reason = label + ' \u9700\u8981\u5361\u7247\u5728 custom_api.apiurl \u4E2D\u586B\u5199\u5916\u90E8\u6A21\u578B\u5730\u5740\uFF1BTavernInAGY \u4E0D\u63D0\u4F9B\u9ED8\u8BA4\u8865\u5168\u901A\u9053\u3002';
      console.warn('[TavernHelper] ' + reason);
      throw new Error(reason);
    }
    const messages = buildGenerationMessages(request);
    const injects = (!isRaw && Array.isArray(request.injects)) ? request.injects : [];
    for (let i = 0; i < injects.length; i++){
      const injection = injects[i];
      if (!injection || typeof injection.content !== 'string' || !injection.content.trim()) continue;
      const depth = typeof injection.depth === 'number' && injection.depth >= 0 ? Math.floor(injection.depth) : 0;
      const index = Math.max(0, messages.length - depth);
      messages.splice(index, 0, {
        role: injection.role === 'user' || injection.role === 'assistant' ? injection.role : 'system',
        content: substitudeMacros(injection.content),
      });
    }
    if (messages.length === 0) throw new Error(label + ' \u6CA1\u6709\u53EF\u53D1\u9001\u7684\u6D88\u606F');
    try { await emitPairAndWait(iframe_events.GENERATION_STARTED, null, generationId); } catch(e){}
    let text = '';
    let failure = '';
    try {
      const payload = { messages: messages, model: api.model || '', stream: false, custom_url: api.custom_url };
      if (api.proxy_password) payload.proxy_password = api.proxy_password;
      const response = await fetch('/api/backends/chat-completions/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      let body = null;
      try { body = await response.json(); } catch(e){ body = null; }
      if (!response.ok) {
        failure = (body && body.error && body.error.message) || ('HTTP ' + response.status);
      } else {
        const choice = body && Array.isArray(body.choices) ? body.choices[0] : null;
        let content = choice ? (choice.message ? choice.message.content : choice.text) : (body ? body.text : '');
        if (Array.isArray(content)) content = content.map(function(part){ return part && typeof part.text === 'string' ? part.text : ''; }).join('');
        text = typeof content === 'string' ? content : '';
      }
    } catch(e){
      failure = String(e && e.message ? e.message : e);
    }
    if (request.should_stream) {
      try { await emitPairAndWait(iframe_events.STREAM_TOKEN_RECEIVED_FULLY, null, text, generationId); } catch(e){}
    }
    try { await emitPairAndWait(iframe_events.GENERATION_ENDED, null, text, generationId); } catch(e){}
    if (failure) {
      console.warn('[TavernHelper] ' + label + ' \u5931\u8D25\uFF1A' + failure);
      throw new Error(failure);
    }
    return text;
  }
  function generate(params){ return runScriptGeneration(params, false); }
  function generateRaw(params){ return runScriptGeneration(params, true); }

  const TavernHelper = {
    getVariables,
    getAllVariables,
    getVariable,
    replaceVariables,
    insertVariables,
    insertOrAssignVariables,
    deleteVariable,
    updateVariablesWith,
    getChatMessages,
    setChatMessages,
    createChatMessages,
    deleteChatMessages,
    rotateChatMessages,
    getCurrentMessageId,
    getLastMessageId,
    initializeGlobal,
    waitGlobalInitialized,
    triggerSlash,
    substitudeMacros,
    substituteMacros,
    eventOn,
    eventOnButton,
    eventOnce,
    eventEmit,
    eventEmitAndWait,
    eventMakeLast,
    eventMakeFirst,
    eventRemoveListener,
    eventClearEvent,
    eventClearListener,
    eventClearAll,
    injectPrompts,
    uninjectPrompts,
    generate,
    generateRaw,
    formatAsTavernRegexedString,
    getWorldbookNames,
    getCharWorldbookNames,
    getCharLorebooks,
    getCurrentCharPrimaryLorebook,
    registerMacroLike,
    unregisterMacroLike,
    getLorebookSettings,
    getTavernHelperVersion,
    getTavernVersion,
    getWorldbook,
    replaceWorldbook,
    updateWorldbookWith,
    createWorldbookEntries,
    deleteWorldbookEntries,
    createWorldbook,
    deleteWorldbook,
    rebindCharWorldbooks,
    createLorebook: createWorldbook,
    deleteLorebook: deleteWorldbook,
    setCurrentCharLorebooks,
    isCharacterTavernRegexesEnabled,
    getTavernRegexes,
    replaceTavernRegexes,
    updateTavernRegexesWith,
    getPresetNames,
    getLoadedPresetName,
    getPreset,
    replacePreset,
    updatePresetWith,
    createPreset,
    createOrReplacePreset,
    loadPreset,
    deletePreset,
    renamePreset,
    getLorebookEntries: getWorldbook,
    setLorebookEntries: replaceWorldbook,
    createLorebookEntries: createWorldbookEntries,
    deleteLorebookEntries: deleteWorldbookEntries,
    registerVariableSchema: registerVariableSchemaUiOnly,
    getScriptId,
    getScriptName,
    getScriptInfo,
    replaceScriptInfo,
    getButtonEvent,
    getScriptButtons,
    replaceScriptButtons,
    appendInexistentScriptButtons,
    getIframeName,
    getCurrentCharacterName,
    getCharData,
  };
  function buildChatMetadataSnapshot(){
    return { variables: getVariables({ type: 'chat' }) };
  }
  const eventTypes = ${safeJsonForInlineScript(ST_EVENT_TYPES)};
  const eventSource = { on: eventOn, once: eventOnce, makeFirst: eventMakeFirst, makeLast: eventMakeLast, off: eventRemoveListener, removeListener: eventRemoveListener, emit: eventEmit, emitAndWait: eventEmitAndWait };
  const getRequestHeaders = () => ({ 'Content-Type': 'application/json' });
  const fallbackSettings = { regexBinding: {}, variables: { global: {} } };
  const SillyTavern = {
    get extensionSettings(){ return window.parent === window ? fallbackSettings : parentContext()?.extensionSettings ?? fallbackSettings; },
    saveSettingsDebounced: () => parentContext()?.saveSettingsDebounced?.(),
    name1: USER,
    name2: CHAR,
    characterId: 0,
    groupId: null,
    get chatId(){ return chatId; },
    onlineStatus: 'connected',
    isSendPress: false,
    getCurrentChatId: () => chatId,
    get characters(){ return [getCharData()]; },
    get chat(){ return contextChat(); },
    get chatMetadata(){ return buildChatMetadataSnapshot(); },
    getContext: function(){
      const host = parentContext();
      return {
        ...(host && { loadWorldInfo: host.loadWorldInfo, saveWorldInfo: host.saveWorldInfo, reloadWorldInfoEditor: host.reloadWorldInfoEditor,
          chatCompletionSettings: host.chatCompletionSettings, getTokenCountAsync: host.getTokenCountAsync,
          ToolManager: host.ToolManager, registerFunctionTool: host.registerFunctionTool,
          unregisterFunctionTool: host.unregisterFunctionTool, canPerformToolCalls: host.canPerformToolCalls }),
        name1: USER,
        name2: CHAR,
        characterId: 0,
        groupId: null,
        chatId,
        onlineStatus: 'connected',
        isSendPress: false,
        getCurrentChatId: () => chatId,
        eventSource, eventTypes, getRequestHeaders,
        extensionSettings: SillyTavern.extensionSettings,
        saveSettingsDebounced: SillyTavern.saveSettingsDebounced,
        characters: [getCharData()],
        chat: contextChat(),
        chatMetadata: buildChatMetadataSnapshot(),
      };
    },
  };

  const REGISTERED_SCHEMAS = [];
  function runRegisteredSchemas(inputStat, emitUpdateIfChanged){
    if (REGISTERED_SCHEMAS.length === 0 || !inputStat || typeof inputStat !== 'object') return inputStat;
    let current = cloneDeep(inputStat);
    const beforeJson = canonicalJson(current);
    for (let i = 0; i < REGISTERED_SCHEMAS.length; i++){
      const schema = REGISTERED_SCHEMAS[i];
      if (!schema || typeof schema.safeParse !== 'function') continue;
      try {
        const res = schema.safeParse(current);
        if (res && res.success && res.data && typeof res.data === 'object') {
          current = res.data;
        }
      } catch(e){
        console.error('[MVU Zod schema]', e);
      }
    }
    const afterJson = canonicalJson(current);
    if (afterJson !== beforeJson) {
      STAT = cloneDeep(current);
      syncFloorVariables();
      if (emitUpdateIfChanged) {
        LAST_PUSHED_STAT_JSON = afterJson;
        try {
          window.parent.postMessage({ widgetId: WID, type: 'tavern:updateStat', statData: STAT, scope: statWriteScope() }, '*');
        } catch(e){}
      }
    }
    return current;
  }

  const MVU_EVENTS = {
    BEFORE_MESSAGE_UPDATE: 'mag_before_message_update',
    COMMAND_PARSED: 'mag_command_parsed',
    VARIABLE_INITIALIZED: 'mag_variable_initialized',
    VARIABLE_UPDATE_STARTED: 'mag_variable_update_started',
    SINGLE_VARIABLE_UPDATED: 'mag_variable_updated',
    VARIABLE_UPDATE_ENDED: 'mag_variable_update_ended',
    MESSAGE_RECEIVED: eventTypes.MESSAGE_RECEIVED,
    MESSAGE_SENT: eventTypes.MESSAGE_SENT,
  };

  const MVU_ALIASES = new Map([
    [MVU_EVENTS.BEFORE_MESSAGE_UPDATE, ['mvu_before_message_update']],
    [MVU_EVENTS.COMMAND_PARSED, ['mvu_command_parsed']],
    [MVU_EVENTS.VARIABLE_INITIALIZED, ['mag_variable_initiailized', 'mvu_variable_initialized']],
    [MVU_EVENTS.VARIABLE_UPDATE_STARTED, ['mvu_variable_update_started']],
    [MVU_EVENTS.SINGLE_VARIABLE_UPDATED, ['mvu_single_variable_updated']],
    [MVU_EVENTS.VARIABLE_UPDATE_ENDED, ['mvu_variable_update_ended']],
    // Backward-compatible aliases for scripts written against pre-v0.8.6 uppercase/legacy event names
    [eventTypes.CHAT_CHANGED, ['chat_changed', 'CHAT_CHANGED']],
    [eventTypes.MESSAGE_RECEIVED, ['MESSAGE_RECEIVED']],
    [eventTypes.MESSAGE_SENT, ['MESSAGE_SENT']],
    [eventTypes.MESSAGE_UPDATED, ['MESSAGE_UPDATED']],
    [eventTypes.MESSAGE_EDITED, ['MESSAGE_EDITED']],
    [eventTypes.MESSAGE_SWIPED, ['MESSAGE_SWIPED']],
    [eventTypes.MESSAGE_DELETED, ['MESSAGE_DELETED']],
    [eventTypes.GENERATION_STARTED, ['GENERATION_STARTED']],
    [eventTypes.GENERATION_ENDED, ['GENERATION_ENDED']],
    [eventTypes.GENERATION_STOPPED, ['GENERATION_STOPPED']],
    [eventTypes.USER_MESSAGE_RENDERED, ['USER_MESSAGE_RENDERED']],
    [eventTypes.CHARACTER_MESSAGE_RENDERED, ['CHARACTER_MESSAGE_RENDERED']],
  ]);

  function makeMvuSnapshot(statObj){
    const s = cloneDeep(statObj || {});
    return {
      stat_data: s,
      display_data: cloneDeep(s),
      delta_data: {},
      initialized_lorebooks: {},
    };
  }

  function emitMvuEvent(evtName, detailObj){
    const extra = Array.prototype.slice.call(arguments, 1);
    const trackMvu = isMvuUpdateEndedEvent(evtName);
    if (trackMvu) mvuUpdateEndedDepth += 1;
    let pending = [];
    try {
      pending = emitLocalTracked(evtName, extra);
      try {
        if (typeof document !== 'undefined' && typeof CustomEvent !== 'undefined') {
          document.dispatchEvent(new CustomEvent(evtName, { detail: detailObj }));
        }
      } catch(e){}
    } finally {
      if (trackMvu) {
        const release = () => { mvuUpdateEndedDepth = Math.max(0, mvuUpdateEndedDepth - 1); };
        if (pending.length > 0) Promise.allSettled(pending).then(release);
        else release();
      }
    }
  }

  let mvuInitEmitted = false;
  function registerMvuSchema(schemaOrFactory){
    let schema = schemaOrFactory;
    if (typeof schemaOrFactory === 'function') {
      try { schema = schemaOrFactory(); } catch(e){ console.error('[MVU Zod schema factory]', e); return false; }
    }
    if (!schema || typeof schema.safeParse !== 'function') return false;
    REGISTERED_SCHEMAS.push(schema);
    try {
      window.parent.postMessage({ widgetId: WID, type: 'tavern:schemaRegistered', count: REGISTERED_SCHEMAS.length }, '*');
    } catch(e){}
    if (STAT && Object.keys(STAT).length > 0) {
      runRegisteredSchemas(STAT, true);
      if (!mvuInitEmitted) {
        mvuInitEmitted = true;
        emitMvuEvent(MVU_EVENTS.VARIABLE_INITIALIZED, makeMvuSnapshot(STAT), CURRENT_ID);
      }
    }
    return true;
  }

  // SillyTavern's registerVariableSchema(schema, {type}) only feeds the variable-manager
  // panel's JSON editor; it never takes part in runtime variable updates. Forwarding it to
  // registerMvuSchema used to push a { stat_data: ... }-shaped schema into REGISTERED_SCHEMAS,
  // where a successful safeParse would replace STAT with a zod-stripped clone. Keep it an
  // explicit no-op instead (registerMvuSchema remains the only runtime schema entry point).
  function registerVariableSchemaUiOnly(schema, option){
    try {
      console.debug('[TavernInAGY] registerVariableSchema is UI-only in SillyTavern; ignored at runtime.',
        option && typeof option === 'object' && option.type ? '(type=' + option.type + ')' : '');
    } catch(e){}
    return true;
  }

  const Mvu = {
    events: MVU_EVENTS,
    z: window.z,
    async reloadInitVar(draft){
      if (!draft || typeof draft !== 'object' || typeof window.parent.__TAVERN_RELOAD_DEFAULTS__ !== 'function') return false;
      const books = await Promise.all(getWorldbookNames().map(async name => ({ name, entries: await getWorldbook(name) })));
      const { initialized, stat } = window.parent.__TAVERN_RELOAD_DEFAULTS__(books, USER, CHAR, draft.stat_data || {});
      if (!initialized.length) return false;
      draft.stat_data = cloneDeep(stat);
      draft.initialized_lorebooks ??= {};
      for (const name of initialized) {
        if (!reservedKey(name) && !Object.hasOwn(draft.initialized_lorebooks, name)) draft.initialized_lorebooks[name] = [];
      }
      return true;
    },
    registerMvuSchema: registerMvuSchema,
    getMvuData: function(option){
      if (option && typeof option === 'object' && (option.type === 'message' || typeof option.message_id === 'number' || typeof option.message_id === 'string')) {
        const vars = getVariables(Object.assign({}, option, { type: 'message' }));
        return Object.assign(makeMvuSnapshot(vars.stat_data), vars);
      }
      return makeMvuSnapshot(STAT);
    },
    replaceMvuData: function(next, option){
      requireWritableMessage(option);
      const prevSnap = makeMvuSnapshot(STAT);
      const unwrapped = (next && typeof next === 'object' && next.stat_data && typeof next.stat_data === 'object') ? next.stat_data : next;
      const derived = runRegisteredSchemas(unwrapped || {}, false);
      saveMessageExtras(option, next);
      pushStatUpdate(derived, prevSnap, option);
      return makeMvuSnapshot(STAT);
    },
    setMvuVariable: function(mvuData, path, value){
      const target = (mvuData && typeof mvuData === 'object' && mvuData.stat_data) ? mvuData.stat_data : mvuData;
      if (target && typeof target === 'object') {
        const previous = getByPath(target, path);
        setByPath(target, path, value);
        if (previous !== value) emitMvuEvent(MVU_EVENTS.SINGLE_VARIABLE_UPDATED, target, path, previous, value);
      }
      return mvuData;
    },
    getRecordFromMvuData: function(mvuData, path){
      const target = (mvuData && typeof mvuData === 'object' && mvuData.stat_data) ? mvuData.stat_data : mvuData;
      return getByPath(target, path);
    },
  };

  function getSharedGlobalHost(){
    try {
      if (window.parent && window.parent !== window && window.parent.document) return window.parent;
    } catch {}
    return window;
  }
  const sharedGlobalHost = getSharedGlobalHost();
  if (${Boolean(!opts.liteProseMode && !opts.helperRuntime && rawHtml.includes("DSHStatus435"))} && sharedGlobalHost !== window) {
    // The Daliang status page opens in a second iframe and looks for the pack API
    // on its launcher. The pack helper publishes it on the app document.
    const baseGallery = Object.freeze({ gallery: base => base });
    Object.defineProperty(window, 'DSHLocalPacks', {
      configurable: true,
      get: () => sharedGlobalHost.DSHLocalPacks || baseGallery
    });
  }
  const sharedGlobals = sharedGlobalHost.__TAVERN_SHARED_GLOBALS__ || (sharedGlobalHost.__TAVERN_SHARED_GLOBALS__ = new Map());
  const sharedPendingGlobals = sharedGlobalHost.__TAVERN_PENDING_GLOBALS__ || (sharedGlobalHost.__TAVERN_PENDING_GLOBALS__ = new Map());
  const ownPublishedGlobals = new Set();

  function waitGlobalInitialized(name){
    if (name in window) return Promise.resolve(window[name]);
    if (sharedGlobals.has(name)) {
      const val = sharedGlobals.get(name);
      try { window[name] = val; } catch {}
      return Promise.resolve(val);
    }
    if (sharedGlobalHost !== window && name in sharedGlobalHost) {
      const val = sharedGlobalHost[name];
      try { window[name] = val; } catch {}
      return Promise.resolve(val);
    }
    if (!sharedPendingGlobals.has(name)) {
      let resolve;
      const promise = new Promise(function(done){ resolve = done; });
      sharedPendingGlobals.set(name, { promise, resolve });
    }
    return sharedPendingGlobals.get(name).promise.then(function(val){
      try { window[name] = val; } catch {}
      return val;
    });
  }

  function initializeGlobal(name, value){
    window[name] = value;
    sharedGlobals.set(name, value);
    if (sharedGlobalHost !== window) {
      try {
        sharedGlobalHost[name] = value;
        ownPublishedGlobals.add(name);
      } catch {}
    }
    const waiting = sharedPendingGlobals.get(name);
    if (waiting) {
      sharedPendingGlobals.delete(name);
      waiting.resolve(value);
    }
  }
  window.addEventListener('pagehide', function(){
    for (const name of ownPublishedGlobals) {
      try {
        if (sharedGlobals.get(name) === window[name]) sharedGlobals.delete(name);
        if (sharedGlobalHost[name] === window[name]) delete sharedGlobalHost[name];
      } catch {}
    }
    ownPublishedGlobals.clear();
  }, { once: true });

  function errorCatched(fn){
    if (typeof fn !== 'function') return fn;
    return function(){
      try {
        const res = fn.apply(this, arguments);
        if (res && typeof res.catch === 'function') {
          return res.catch(function(err){ console.error('[Sandbox errorCatched]', err); });
        }
        return res;
      } catch (err) {
        console.error('[Sandbox errorCatched]', err);
      }
    };
  }

  // Lightweight jQuery-compatible shim for SillyTavern status bars & cards (cross-iframe safe)
  function createJQueryShim(){
    function isDomNode(v){
      return Boolean(v && typeof v === 'object' && (v.nodeType === 1 || v.nodeType === 9 || v.nodeType === 11));
    }
    function isWindowLike(v){
      return Boolean(v && typeof v === 'object' && v.window === v);
    }
    function ownerDocOf(node){
      if (!node) return document;
      if (node.nodeType === 9) return node;
      if (node.ownerDocument) return node.ownerDocument;
      if (node.document && node.document.nodeType === 9) return node.document;
      return document;
    }
    function toEls(sel, root){
      if (!sel) return [];
      if (sel._isJq) return sel._els.slice();
      if (isDomNode(sel) || isWindowLike(sel)) return [sel];
      if (Array.isArray(sel) || (typeof sel === 'object' && typeof sel.length === 'number' && typeof sel !== 'function')) return Array.from(sel);
      if (typeof sel === 'string') {
        const s = sel.trim();
        if (s.startsWith('<')) {
          const targetDoc = ownerDocOf(root);
          const tpl = targetDoc.createElement('template');
          tpl.innerHTML = s;
          return Array.from(tpl.content.children);
        }
        try { return Array.from((root || document).querySelectorAll(s)); } catch { return []; }
      }
      return [];
    }
    function camelToKebab(k){ return String(k).replace(/[A-Z]/g, function(m){ return '-' + m.toLowerCase(); }); }
    function wrap(els){
      const arr = Array.isArray(els) ? els.filter(Boolean) : [];
      const obj = {
        _isJq: true,
        _els: arr,
        length: arr.length,
        get: function(i){ return i === undefined ? arr.slice() : arr[i < 0 ? arr.length + i : i]; },
        eq: function(i){ const idx = i < 0 ? arr.length + i : i; return wrap(arr[idx] ? [arr[idx]] : []); },
        first: function(){ return wrap(arr.length ? [arr[0]] : []); },
        last: function(){ return wrap(arr.length ? [arr[arr.length - 1]] : []); },
        each: function(fn){ for (let i = 0; i < arr.length; i++){ if (fn.call(arr[i], i, arr[i]) === false) break; } return obj; },
        map: function(fn){ return wrap(arr.map(function(el, i){ return fn.call(el, i, el); }).filter(function(x){ return x !== null && x !== undefined; })); },
        find: function(sel){
          const out = [];
          for (const el of arr) {
            if (el && el.querySelectorAll) {
              try { out.push(...Array.from(el.querySelectorAll(sel))); } catch {}
            }
          if (out.length === 0 && typeof sel === 'string' && arr.some(isComposerLookupRoot)) {
            const kind = matchComposerBridgeKind(sel);
            if (kind) return wrap([resolveHostComposerElement(kind)]);
          }
          return wrap(Array.from(new Set(out)));
        },
        filter: function(selOrFn){
          if (typeof selOrFn === 'function') {
            return wrap(arr.filter(function(el, i){ return Boolean(selOrFn.call(el, i, el)); }));
          }
          if (typeof selOrFn === 'string') {
            return wrap(arr.filter(function(el){
              try { return Boolean(el && el.matches && el.matches(selOrFn)); } catch { return false; }
            }));
          }
          return wrap([]);
        },
        children: function(sel){
          const out = [];
          for (const el of arr) {
            for (const c of Array.from((el && el.children) || [])) {
              if (!sel || (c.matches && c.matches(sel))) out.push(c);
            }
          }
          return wrap(out);
        },
        parent: function(sel){
          const out = [];
          for (const el of arr) {
            const p = el && el.parentElement;
            if (p && (!sel || (p.matches && p.matches(sel)))) out.push(p);
          }
          return wrap(Array.from(new Set(out)));
        },
        closest: function(sel){
          const out = [];
          for (const el of arr) {
            const c = el && el.closest ? el.closest(sel) : null;
            if (c) out.push(c);
          }
          return wrap(Array.from(new Set(out)));
        },
        siblings: function(sel){
          const out = [];
          for (const el of arr) {
            const p = el && el.parentElement;
            if (!p) continue;
            for (const c of Array.from(p.children)) {
              if (c !== el && (!sel || (c.matches && c.matches(sel)))) out.push(c);
            }
          }
          return wrap(Array.from(new Set(out)));
        },
        text: function(val){
          if (val === undefined) return arr.map(function(el){ return el.textContent || ''; }).join('');
          for (const el of arr) el.textContent = String(val);
          return obj;
        },
        html: function(val){
          if (val === undefined) return arr[0] ? arr[0].innerHTML : '';
          for (const el of arr) el.innerHTML = String(val);
          return obj;
        },
        val: function(val){
          if (val === undefined) return arr[0] ? arr[0].value : undefined;
          for (const el of arr) el.value = val;
          return obj;
        },
        attr: function(name, val){
          if (typeof name === 'object' && name) {
            for (const [k, v] of Object.entries(name)) obj.attr(k, v);
            return obj;
          }
          if (val === undefined) return arr[0] && arr[0].getAttribute ? arr[0].getAttribute(name) : undefined;
          for (const el of arr) { if (el.setAttribute) el.setAttribute(name, String(val)); }
          return obj;
        },
        removeAttr: function(name){ for (const el of arr){ if (el.removeAttribute) el.removeAttribute(name); } return obj; },
        prop: function(name, val){
          if (val === undefined) return arr[0] ? arr[0][name] : undefined;
          for (const el of arr) el[name] = val;
          return obj;
        },
        data: function(key, val){
          if (key === undefined) return arr[0] && arr[0].dataset ? Object.assign({}, arr[0].dataset) : {};
          const attrName = 'data-' + camelToKebab(key);
          if (val === undefined) {
            const el = arr[0];
            if (!el) return undefined;
            if (el._jqData && key in el._jqData) return el._jqData[key];
            const raw = el.getAttribute ? el.getAttribute(attrName) : null;
            if (raw === null) return undefined;
            if (raw === 'true') return true;
            if (raw === 'false') return false;
            if (raw !== '' && !Number.isNaN(Number(raw))) return Number(raw);
            return raw;
          }
          for (const el of arr) {
            if (!el._jqData) el._jqData = {};
            el._jqData[key] = val;
            if (typeof val !== 'object' && el.setAttribute) el.setAttribute(attrName, String(val));
          }
          return obj;
        },
        css: function(prop, val){
          if (typeof prop === 'object' && prop) {
            for (const [k, v] of Object.entries(prop)) obj.css(k, v);
            return obj;
          }
          if (val === undefined) {
            if (!arr[0]) return '';
            const view = (arr[0].ownerDocument && arr[0].ownerDocument.defaultView) || window;
            return view.getComputedStyle(arr[0]).getPropertyValue(camelToKebab(prop));
          }
          for (const el of arr) { if (el.style) el.style[prop] = String(val); }
          return obj;
        },
        addClass: function(cls){
          const parts = String(cls || '').trim().split(/s+/).filter(Boolean);
          for (const el of arr) { if (el.classList) parts.forEach(function(c){ el.classList.add(c); }); }
          return obj;
        },
        removeClass: function(cls){
          const parts = String(cls || '').trim().split(/s+/).filter(Boolean);
          for (const el of arr) {
            if (!el.classList) continue;
            if (parts.length === 0) el.className = '';
            else parts.forEach(function(c){ el.classList.remove(c); });
          }
          return obj;
        },
        toggleClass: function(cls, force){
          const parts = String(cls || '').trim().split(/s+/).filter(Boolean);
          for (const el of arr) {
            if (!el.classList) continue;
            parts.forEach(function(c){ force === undefined ? el.classList.toggle(c) : el.classList.toggle(c, Boolean(force)); });
          }
          return obj;
        },
        hasClass: function(cls){ return arr.some(function(el){ return el.classList && el.classList.contains(cls); }); },
        on: function(evts, selOrFn, maybeFn){
          const delegate = typeof selOrFn === 'string' ? selOrFn : null;
          const handler = delegate ? maybeFn : selOrFn;
          if (typeof handler !== 'function') return obj;
          const names = String(evts || '').trim().split(/s+/).filter(Boolean);
          for (const el of arr) {
            if (!el.addEventListener) continue;
            if (!el._jqListeners) el._jqListeners = [];
            for (const rawName of names) {
              const evtName = rawName.split('.')[0];
              const listener = delegate
                ? function(e){
                    const matched = e.target && e.target.closest ? e.target.closest(delegate) : null;
                    if (matched && el.contains(matched)) handler.call(matched, e);
                  }
                : function(e){ handler.call(el, e); };
              el.addEventListener(evtName, listener);
              el._jqListeners.push({ rawName, evtName, handler, listener });
            }
          }
          return obj;
        },
        off: function(evts, handler){
          const names = evts ? String(evts).trim().split(/s+/).filter(Boolean) : null;
          for (const el of arr) {
            if (!el._jqListeners) continue;
            el._jqListeners = el._jqListeners.filter(function(item){
              const nameMatch = !names || names.some(function(n){ return n === item.rawName || n === item.evtName; });
              const fnMatch = !handler || item.handler === handler;
              if (nameMatch && fnMatch) {
                el.removeEventListener(item.evtName, item.listener);
                return false;
              }
              return true;
            });
          }
          return obj;
        },
        one: function(evts, fn){
          if (typeof fn !== 'function') return obj;
          const wrapped = function(e){ obj.off(evts, wrapped); return fn.call(this, e); };
          return obj.on(evts, wrapped);
        },
        click: function(fn){ return typeof fn === 'function' ? obj.on('click', fn) : obj.trigger('click'); },
        trigger: function(evtName){
          for (const el of arr) { if (el.dispatchEvent) el.dispatchEvent(new Event(evtName, { bubbles: true })); }
          return obj;
        },
        empty: function(){ for (const el of arr) el.innerHTML = ''; return obj; },
        append: function(content){
          for (const el of arr) {
            if (typeof content === 'string') el.insertAdjacentHTML('beforeend', content);
            else for (const child of toEls(content)) el.appendChild(child);
          }
          return obj;
        },
        appendTo: function(target){
          const targets = toEls(target);
          if (targets.length > 0) {
            for (const el of arr) { targets[0].appendChild(el); }
          }
          return obj;
        },
        prepend: function(content){
          for (const el of arr) {
            if (typeof content === 'string') el.insertAdjacentHTML('afterbegin', content);
            else for (const child of toEls(content).reverse()) el.insertBefore(child, el.firstChild);
          }
          return obj;
        },
        prependTo: function(target){
          const targets = toEls(target);
          if (targets.length > 0) {
            for (const el of arr.slice().reverse()) { targets[0].insertBefore(el, targets[0].firstChild); }
          }
          return obj;
        },
        remove: function(){ for (const el of arr){ if (el.parentNode) el.parentNode.removeChild(el); } return obj; },
        show: function(){ for (const el of arr){ if (el.style) el.style.display = ''; } return obj; },
        hide: function(){ for (const el of arr){ if (el.style) el.style.display = 'none'; } return obj; },
        toggle: function(force){
          for (const el of arr) {
            if (!el.style) continue;
            const view = (el.ownerDocument && el.ownerDocument.defaultView) || window;
            const hidden = force !== undefined ? !force : view.getComputedStyle(el).display === 'none';
            el.style.display = hidden ? '' : 'none';
          }
          return obj;
        },
        ready: function(fn){
          if (typeof fn !== 'function') return obj;
          const targetDoc = ownerDocOf(arr[0]);
          const callback = ownedCallback(fn);
          if (targetDoc && targetDoc.readyState === 'loading') {
            targetDoc.addEventListener('DOMContentLoaded', () => callback(jQ), { once: true });
          } else {
            callback(jQ);
          }
          return obj;
        },
        is: function(sel){ return arr.some(function(el){ return el.matches && el.matches(sel); }); },
      };
      for (let i = 0; i < arr.length; i++) obj[i] = arr[i];
      return obj;
    }
    function jQ(sel, ctx){
      if (typeof sel === 'function') {
        const callback = ownedCallback(sel);
        if (document.readyState === 'loading') {
          document.addEventListener('DOMContentLoaded', () => callback(jQ), { once: true });
        } else {
          callback(jQ);
        }
        return wrap([document]);
      }
      return wrap(toEls(sel, ctx));
    }
    jQ.fn = {};
    jQ.extend = Object.assign;
    return jQ;
  }

  // --- Composer DOM bridge (#send_textarea / #send_but) ---
  // Bridge direct #send_textarea / #send_but lookups (via document or jQuery) to the real
  // host composer when same-origin, or to an off-DOM proxy backed by STAGED_INPUT + /setinput
  // + /trigger when running inside an opaque iframe or while off the chat tab.
  const COMPOSER_TEXTAREA_RE = /^(?:textarea)?#send_textarea$/i;
  const COMPOSER_SEND_BTN_RE = /^(?:button|div|span)?#send_but(?:_sheld)?$/i;
  const WORLD_INFO_SORT_ORDER_RE = /^(?:select)?#world_info_sort_order$/i;
  let virtualComposerInput = null;
  let virtualComposerSendBtn = null;
  let virtualWorldInfoSortSelect = null;

  function matchComposerBridgeKind(sel) {
    if (typeof sel !== 'string') return null;
    const trimmed = sel.trim();
    if (COMPOSER_TEXTAREA_RE.test(trimmed)) return 'textarea';
    if (COMPOSER_SEND_BTN_RE.test(trimmed)) return 'button';
    if (WORLD_INFO_SORT_ORDER_RE.test(trimmed)) return 'world_info_sort_order';
    return null;
  }

  function clearVirtualComposerInput() {
    STAGED_INPUT = '';
    if (!virtualComposerInput) return;
    if (typeof HTMLTextAreaElement !== 'undefined') {
      try {
        const protoDesc = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
        if (protoDesc && protoDesc.set) {
          protoDesc.set.call(virtualComposerInput, '');
          return;
        }
      } catch {}
    }
  }

  function syncStagedInputToHost(text) {
    const str = String(text == null ? '' : text);
    STAGED_INPUT = str;
    if (str.length > 0) {
      try {
        window.parent.postMessage({ widgetId: WID, type: 'tavern:slash', cmd: '/setinput ' + str }, '*');
      } catch {}
    }
  }

  function createFallbackListenerTarget(base) {
    const listeners = new Map();
    return Object.assign(base, {
      addEventListener(type, fn) {
        if (typeof fn !== 'function') return;
        const key = String(type || '');
        if (!listeners.has(key)) listeners.set(key, []);
        listeners.get(key).push(fn);
      },
      removeEventListener(type, fn) {
        const list = listeners.get(String(type || ''));
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      },
      dispatchEvent(evt) {
        const key = String(evt && evt.type ? evt.type : evt || '');
        const list = listeners.get(key);
        if (list) list.slice().forEach((fn) => { try { fn.call(base, evt); } catch {} });
        return true;
      },
      focus() {},
      setAttribute() {},
      getAttribute() { return null; },
    });
  }

  function getOrCreateVirtualComposerInput() {
    if (virtualComposerInput) return virtualComposerInput;
    const hasDomFactory = typeof document !== 'undefined' && typeof document.createElement === 'function';
    const el = hasDomFactory
      ? document.createElement('textarea')
      : createFallbackListenerTarget({ id: 'send_textarea', tagName: 'TEXTAREA', nodeType: 1, disabled: false });
    el.id = 'send_textarea';
    if (typeof el.setAttribute === 'function') el.setAttribute('data-tavern-virtual-composer', '1');
    const protoDesc = typeof HTMLTextAreaElement !== 'undefined'
      ? Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')
      : null;
    const readNative = () => (protoDesc && protoDesc.get && hasDomFactory ? String(protoDesc.get.call(el) ?? '') : String(STAGED_INPUT ?? ''));
    const writeNative = (v) => {
      if (protoDesc && protoDesc.set && hasDomFactory) {
        try { protoDesc.set.call(el, v); } catch {}
      }
    };
    try {
      Object.defineProperty(el, 'value', {
        configurable: true,
        enumerable: true,
        get() { return STAGED_INPUT; },
        set(v) {
          const str = String(v == null ? '' : v);
          writeNative(str);
          syncStagedInputToHost(str);
        },
      });
    } catch {}
    const onInputOrChange = () => {
      const nativeVal = readNative();
      if (nativeVal !== STAGED_INPUT) syncStagedInputToHost(nativeVal);
    };
    if (typeof el.addEventListener === 'function') {
      el.addEventListener('input', onInputOrChange);
      el.addEventListener('change', onInputOrChange);
    }
    virtualComposerInput = el;
    return el;
  }

  function getOrCreateVirtualComposerSendBtn() {
    if (virtualComposerSendBtn) return virtualComposerSendBtn;
    const hasDomFactory = typeof document !== 'undefined' && typeof document.createElement === 'function';
    const btn = hasDomFactory
      ? document.createElement('button')
      : createFallbackListenerTarget({ id: 'send_but', tagName: 'BUTTON', nodeType: 1, disabled: false });
    btn.id = 'send_but';
    if ('type' in btn) btn.type = 'button';
    if (typeof btn.setAttribute === 'function') btn.setAttribute('data-tavern-virtual-send', '1');
    const triggerComposerSend = () => {
      if (virtualComposerInput && typeof HTMLTextAreaElement !== 'undefined') {
        try {
          const protoDesc = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
          const nativeVal = protoDesc && protoDesc.get ? String(protoDesc.get.call(virtualComposerInput) ?? '') : '';
          if (nativeVal && nativeVal !== STAGED_INPUT) STAGED_INPUT = nativeVal;
        } catch {}
      }
      if (String(STAGED_INPUT || '').trim()) {
        void triggerSlash('/trigger');
        clearVirtualComposerInput();
      }
    };
    btn.click = function() {
      triggerComposerSend();
    };
    if (typeof btn.addEventListener === 'function') {
      btn.addEventListener('click', triggerComposerSend);
    }
    virtualComposerSendBtn = btn;
    return btn;
  }

  function isComposerLookupRoot(root) {
    if (root === undefined || root === null || root === document) return true;
    try {
      return Boolean(window.parent && window.parent !== window && root === window.parent.document);
    } catch {
      return false;
    }
  }

  function getOrCreateVirtualWorldInfoSortSelect() {
    if (virtualWorldInfoSortSelect) return virtualWorldInfoSortSelect;
    const hasDomFactory = typeof document !== 'undefined' && typeof document.createElement === 'function';
    const el = hasDomFactory
      ? document.createElement('select')
      : createFallbackListenerTarget({ id: 'world_info_sort_order', tagName: 'SELECT', nodeType: 1, disabled: false, value: '13' });
    el.id = 'world_info_sort_order';
    if (typeof el.setAttribute === 'function') el.setAttribute('data-tavern-virtual-control', '1');
    if (hasDomFactory && typeof el.appendChild === 'function') {
      const opt = document.createElement('option');
      opt.value = '13';
      opt.textContent = 'Custom';
      el.appendChild(opt);
    }
    let lastSyncJson = '';
    const postSortSync = () => {
      const payload = { value: String(el.value ?? ''), disabled: Boolean(el.disabled) };
      const json = JSON.stringify(payload);
      if (json === lastSyncJson) return;
      lastSyncJson = json;
      try {
        window.parent.postMessage({ widgetId: WID, type: 'tavern:worldInfoSortSync', ...payload }, '*');
      } catch {}
    };
    const protoDisabled = typeof HTMLSelectElement !== 'undefined'
      ? Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'disabled')
      : null;
    let fallbackDisabled = Boolean(el.disabled);
    try {
      Object.defineProperty(el, 'disabled', {
        configurable: true,
        enumerable: true,
        get() {
          return protoDisabled && protoDisabled.get && hasDomFactory ? Boolean(protoDisabled.get.call(el)) : fallbackDisabled;
        },
        set(v) {
          const next = Boolean(v);
          fallbackDisabled = next;
          if (protoDisabled && protoDisabled.set && hasDomFactory) {
            try { protoDisabled.set.call(el, next); } catch {}
          }
          postSortSync();
        },
      });
    } catch {}
    if (typeof el.addEventListener === 'function') {
      el.addEventListener('change', postSortSync);
    }
    el.value = '13';
    virtualWorldInfoSortSelect = el;
    return el;
  }

  function resolveHostComposerElement(kind) {
    const targetId = kind === 'textarea' ? 'send_textarea' : kind === 'button' ? 'send_but' : 'world_info_sort_order';
    try {
      if (window.parent && window.parent !== window && window.parent.document && typeof window.parent.document.getElementById === 'function') {
        const hostEl = window.parent.document.getElementById(targetId);
        if (hostEl) return hostEl;
      }
    } catch {
      // Opaque iframe cannot inspect parent.document; fall back to off-DOM virtual bridge.
    }
    if (kind === 'world_info_sort_order') return getOrCreateVirtualWorldInfoSortSelect();
    return kind === 'textarea' ? getOrCreateVirtualComposerInput() : getOrCreateVirtualComposerSendBtn();
  }

  if (typeof document !== 'undefined' && document) {
    if (typeof document.getElementById === 'function') {
      const nativeGetById = document.getElementById.bind(document);
      document.getElementById = function(id) {
        const found = nativeGetById(id);
        if (found) return found;
        const kind = id === 'send_textarea'
          ? 'textarea'
          : (id === 'send_but' || id === 'send_but_sheld'
            ? 'button'
            : (id === 'world_info_sort_order' ? 'world_info_sort_order' : null));
        return kind ? resolveHostComposerElement(kind) : null;
      };
    }
    if (typeof document.querySelector === 'function') {
      const nativeQuerySelector = document.querySelector.bind(document);
      document.querySelector = function(sel) {
        const found = nativeQuerySelector(sel);
        if (found) return found;
        const kind = matchComposerBridgeKind(sel);
        return kind ? resolveHostComposerElement(kind) : null;
      };
    }
    if (typeof document.querySelectorAll === 'function') {
      const nativeQuerySelectorAll = document.querySelectorAll.bind(document);
      document.querySelectorAll = function(sel) {
        const found = nativeQuerySelectorAll(sel);
        if (found && found.length > 0) return found;
        const kind = matchComposerBridgeKind(sel);
        return kind ? [resolveHostComposerElement(kind)] : found;
      };
    }
  }

  const baseJQuery = typeof window.jQuery === 'function' ? window.jQuery : createJQueryShim();
  if (baseJQuery.valHooks) {
    const prevTextareaHook = baseJQuery.valHooks.textarea;
    const prevSet = prevTextareaHook && typeof prevTextareaHook.set === 'function' ? prevTextareaHook.set : null;
    baseJQuery.valHooks.textarea = Object.assign({}, prevTextareaHook, {
      set(elem, value) {
        if (!elem || elem.id !== 'send_textarea') {
          return prevSet ? prevSet.call(this, elem, value) : undefined;
        }
        const res = prevSet ? prevSet.call(this, elem, value) : undefined;
        if (res === undefined) {
          elem.value = value == null ? '' : String(value);
        }
        if (typeof elem.dispatchEvent === 'function') {
          try {
            const EventCtor = (elem.ownerDocument && elem.ownerDocument.defaultView && elem.ownerDocument.defaultView.Event) || Event;
            elem.dispatchEvent(new EventCtor('input', { bubbles: true }));
          } catch {}
        }
        return elem;
      },
    });
  }
  const jQueryShim = new Proxy(baseJQuery, {
    apply(target, receiver, args){
      const result = Reflect.apply(target, receiver, args);
      if (
        result &&
        result.length === 0 &&
        typeof args[0] === 'string' &&
        isComposerLookupRoot(args[1])
      ) {
        const kind = matchComposerBridgeKind(args[0]);
        if (kind) {
          return Reflect.apply(target, receiver, [resolveHostComposerElement(kind)]);
        }
      }
      return result;
    },
  });
  if (baseJQuery.fn?.jquery) {
    const nativeFind = baseJQuery.fn.find;
    if (typeof nativeFind === 'function') {
      baseJQuery.fn.find = function(sel){
        const result = nativeFind.apply(this, arguments);
        if (result && result.length === 0 && typeof sel === 'string') {
          let hasRoot = false;
          for (let i = 0; i < this.length; i++){
            if (isComposerLookupRoot(this[i])) { hasRoot = true; break; }
          }
          if (hasRoot) {
            const kind = matchComposerBridgeKind(sel);
            if (kind) return this.pushStack([resolveHostComposerElement(kind)]);
          }
        }
        return result;
      };
    }
    const nativeReady = baseJQuery.fn.ready;
    baseJQuery.fn.ready = function(fn){
      const targetDocument = this[0];
      if (typeof fn !== 'function' || targetDocument?.nodeType !== 9 || targetDocument === document) {
        return nativeReady.apply(this, arguments);
      }
      // Card-created inner frames often use base$(theirDocument).ready(...).
      // jQuery's native ready queue belongs to the outer library instance.
      const notify = () => fn.call(targetDocument, jQueryShim);
      if (targetDocument.readyState === 'loading') targetDocument.addEventListener('DOMContentLoaded', notify, { once: true });
      else setTimeout(notify, 0);
      return this;
    };
  }
  window.__tavernScriptCallbacks = function(owner, id){
    // Lexical entry points also retain the registering script after a top-level await.
    const scopedJQ = new Proxy(jQueryShim, {
      apply(target, receiver, args){
        if (typeof args[0] === 'function') args[0] = ownedCallback(args[0], owner, id);
        const result = Reflect.apply(target, receiver, args);
        if (target.fn?.jquery && args[0]?.nodeType === 9) {
          const ready = result.ready;
          result.ready = function(fn){
            return ready.call(this, typeof fn === 'function' ? ownedCallback(fn, owner, id) : fn);
          };
        }
        return result;
      },
    });
    return {
      $: scopedJQ, jQuery: scopedJQ,
      eventOn: (evt, fn) => registerListener(evt, fn, 'on', owner, id),
      eventOnButton: (name, fn) => registerListener(buttonEvent(id, name), fn, 'on', owner, id),
      eventOnce: (evt, fn) => registerListener(evt, fn, 'once', owner, id),
      eventMakeFirst: (evt, fn) => registerListener(evt, fn, 'first', owner, id),
      eventMakeLast: (evt, fn) => registerListener(evt, fn, 'last', owner, id),
    };
  };

  // Safe in-memory localStorage fallback inside opaque-origin sandbox="allow-scripts" iframes
  try {
    window.localStorage.getItem('__tavern_ls_probe__');
  } catch {
    const memStore = new Map();
    const fakeStorage = {
      getItem: function(k){ return memStore.has(String(k)) ? memStore.get(String(k)) : null; },
      setItem: function(k, v){ memStore.set(String(k), String(v)); },
      removeItem: function(k){ memStore.delete(String(k)); },
      clear: function(){ memStore.clear(); },
      key: function(i){ return Array.from(memStore.keys())[i] ?? null; },
      get length(){ return memStore.size; },
    };
    try { Object.defineProperty(window, 'localStorage', { value: fakeStorage, configurable: true }); } catch {}
  }

  const tavern_events = eventTypes;
  const iframe_events = ${safeJsonForInlineScript(IFRAME_EVENT_TYPES)};
  TavernHelper.tavern_events = tavern_events;
  TavernHelper.iframe_events = iframe_events;

  window.triggerSlash = triggerSlash;
  window.getVariables = getVariables;
  window.getAllVariables = getAllVariables;
  window.getVariable = getVariable;
  window.replaceVariables = replaceVariables;
  window.insertVariables = insertVariables;
  window.insertOrAssignVariables = insertOrAssignVariables;
  window.deleteVariable = deleteVariable;
  window.updateVariablesWith = updateVariablesWith;
  window.getChatMessages = getChatMessages;
  window.setChatMessages = setChatMessages;
  window.createChatMessages = createChatMessages;
  window.deleteChatMessages = deleteChatMessages;
  window.rotateChatMessages = rotateChatMessages;
  window.getCurrentMessageId = getCurrentMessageId;
  window.getLastMessageId = getLastMessageId;
  window.substitudeMacros = substitudeMacros;
  window.substituteMacros = substituteMacros;
  window.eventOn = eventOn;
  window.eventOnButton = eventOnButton;
  window.eventOnce = eventOnce;
  window.eventEmit = eventEmit;
  window.eventEmitAndWait = eventEmitAndWait;
  window.eventMakeLast = eventMakeLast;
  window.eventMakeFirst = eventMakeFirst;
  window.eventRemoveListener = eventRemoveListener;
  window.eventClearEvent = eventClearEvent;
  window.eventClearListener = eventClearListener;
  window.eventClearAll = eventClearAll;
  window.injectPrompts = injectPrompts;
  window.uninjectPrompts = uninjectPrompts;
  window.generate = generate;
  window.generateRaw = generateRaw;
  window.getWorldbookNames = getWorldbookNames;
  window.getCharWorldbookNames = getCharWorldbookNames;
  window.getCharLorebooks = getCharLorebooks;
  window.getCurrentCharPrimaryLorebook = getCurrentCharPrimaryLorebook;
  window.registerMacroLike = registerMacroLike;
  window.unregisterMacroLike = unregisterMacroLike;
  window.getLorebookSettings = getLorebookSettings;
  window.getTavernHelperVersion = getTavernHelperVersion;
  window.getTavernVersion = getTavernVersion;
  window.getWorldbook = getWorldbook;
  window.replaceWorldbook = replaceWorldbook;
  window.updateWorldbookWith = updateWorldbookWith;
  window.createWorldbookEntries = createWorldbookEntries;
  window.deleteWorldbookEntries = deleteWorldbookEntries;
  window.createWorldbook = createWorldbook;
  window.deleteWorldbook = deleteWorldbook;
  window.rebindCharWorldbooks = rebindCharWorldbooks;
  window.createLorebook = createWorldbook;
  window.deleteLorebook = deleteWorldbook;
  window.setCurrentCharLorebooks = setCurrentCharLorebooks;
  window.isCharacterTavernRegexesEnabled = isCharacterTavernRegexesEnabled;
  window.getTavernRegexes = getTavernRegexes;
  window.replaceTavernRegexes = replaceTavernRegexes;
  window.updateTavernRegexesWith = updateTavernRegexesWith;
  window.getPresetNames = getPresetNames;
  window.getLoadedPresetName = getLoadedPresetName;
  window.getPreset = getPreset;
  window.replacePreset = replacePreset;
  window.updatePresetWith = updatePresetWith;
  window.createPreset = createPreset;
  window.createOrReplacePreset = createOrReplacePreset;
  window.loadPreset = loadPreset;
  window.deletePreset = deletePreset;
  window.renamePreset = renamePreset;
  window.getLorebookEntries = getWorldbook;
  window.setLorebookEntries = replaceWorldbook;
  window.createLorebookEntries = createWorldbookEntries;
  window.deleteLorebookEntries = deleteWorldbookEntries;
  window.getScriptId = getScriptId;
  window.getScriptName = getScriptName;
  Object.assign(window, { getScriptInfo, replaceScriptInfo, getButtonEvent, getScriptButtons, replaceScriptButtons, appendInexistentScriptButtons, getRequestHeaders });
  window.getIframeName = getIframeName;
  window.getCurrentCharacterName = getCurrentCharacterName;
  window.getCharData = getCharData;
  window.TavernHelper = TavernHelper;
  window.SillyTavern = SillyTavern;
  window.Mvu = Mvu;
  window.registerMvuSchema = registerMvuSchema;
  window.registerVariableSchema = registerVariableSchemaUiOnly;
  window.initializeGlobal = initializeGlobal;
  window.waitGlobalInitialized = waitGlobalInitialized;
  window.errorCatched = errorCatched;
  window.tavern_events = tavern_events;
  window.iframe_events = iframe_events;
  window.regex_placement = regex_placement;
  TavernHelper.regex_placement = regex_placement;
  window.jQuery = jQueryShim;
  window.$ = jQueryShim;

  try {
    const parentEvents = window.parent.SillyTavern?.getContext().eventSource;
    if (parentEvents && window.parent !== window) {
      const updated = (name, entries) => {
        WORLDBOOK_CACHE.set(name, cloneDeep(entries));
        emitLocal(eventTypes.WORLDINFO_UPDATED, [name, entries]);
      };
      parentEvents.on(eventTypes.WORLDINFO_UPDATED, updated);
      window.addEventListener('pagehide', () => parentEvents.removeListener(eventTypes.WORLDINFO_UPDATED, updated), { once: true });
    }
  } catch { /* Opaque floor frames use their own worldbook bridge. */ }

  let activeGenAbort = null;
  window.addEventListener('message', function(evt){
    const msg = evt && evt.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'tavern:previewSettlement') {
      if (!${Boolean(opts.helperRuntime && opts.previewSettlement)} || evt.source !== window.parent ||
          !writeTurnId || msg.turnId !== writeTurnId) return;
      const scope = statWriteScope();
      const snapshot = makeMvuSnapshot(STAT);
      const previous = helperHostChat()?.slice(0, -1).findLast(row => !row.is_user && !row.is_system);
      const before = previous?.variables?.[previous.swipe_id ?? 0]?.stat_data ?? STAT;
      void emitLocalAsync(MVU_EVENTS.VARIABLE_UPDATE_ENDED, [snapshot, makeMvuSnapshot(before)]).then(() => {
        if (JSON.stringify(scope) !== JSON.stringify(statWriteScope())) return;
        window.parent.postMessage({ widgetId: WID, type: 'tavern:settlementPreview', scope, statData: snapshot.stat_data }, '*');
      });
      return;
    }
    if (msg.type === 'tavern:hostEvent' && typeof msg.event === 'string' && msg.event) {
      if (evt.source !== window.parent && evt.source !== window) return;
      if (typeof msg.originWidgetId === 'string' && msg.originWidgetId && msg.originWidgetId === WID) return;
      // Once any floor is sent (by a script or by the user typing), the staged /trigger text is
      // consumed; keeping it would let a later bare /trigger resend an old line.
      if (msg.event === tavern_events.MESSAGE_SENT) clearVirtualComposerInput();
      const done = emitLocal(msg.event, Array.isArray(msg.args) ? msg.args : []);
      postH();
      if (done && typeof done.then === 'function') done.then(postH, postH);
      return;
    }
    if (msg.type === 'tavern:helperControlResult' && typeof msg.requestId === 'string') {
      if (evt.source !== window.parent && evt.source !== window) return;
      if (msg.widgetId && msg.widgetId !== WID) return;
      const resolve = PENDING_CONTROL_REQS.get(msg.requestId);
      if (resolve) {
        PENDING_CONTROL_REQS.delete(msg.requestId);
        resolve(msg);
      }
      return;
    }
    if (msg.type === 'tavern:apiProxyResponse' || msg.type === 'tavern:scriptButtonClick' || msg.type === 'tavern:prepareGeneration') {
      if (evt.source !== window.parent && evt.source !== window) return;
      if (msg.type === 'tavern:apiProxyResponse') {
        if (msg.widgetId === WID) apiRequests.get(msg.requestId)?.(msg);
      } else if (msg.type === 'tavern:scriptButtonClick') {
        if (typeof msg.scriptId === 'string' && typeof msg.buttonName === 'string') {
          emitLocal(buttonEvent(msg.scriptId, msg.buttonName), []);
        }
      } else if (typeof msg.requestId === 'string') {
        const reqId = msg.requestId;
        const userText = typeof msg.userText === 'string' ? msg.userText : '';
        const genType = typeof msg.generationType === 'string' && msg.generationType ? msg.generationType : 'normal';
        if (activeGenAbort) {
          try { activeGenAbort.abort(); } catch {}
        }
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        activeGenAbort = controller;
        (async function(){
          try {
            // Strip any stale pending user placeholder from an earlier cancelled send
            for (let i = CHAT.length - 1; i >= 0; i--){
              if (CHAT[i] && CHAT[i].__pendingUser) CHAT.splice(i, 1);
            }
            const nextId = CHAT.length > 0 ? (Number(CHAT[CHAT.length - 1].message_id) || 0) + 1 : 0;
            CHAT.push({
              message_id: nextId,
              name: USER,
              role: 'user',
              is_user: true,
              is_system: false,
              is_hidden: false,
              mes: userText,
              message: userText,
              __pendingUser: true,
            });
            LAST_MESSAGE_ID = nextId;
            const userChatIndex = getLastMessageId();
            const options = {
              automatic_trigger: false,
              quiet_prompt: false,
              quietToLoud: false,
              signal: controller ? controller.signal : undefined,
            };
            await emitPairAndWait(tavern_events.MESSAGE_SENT, eventTypes.MESSAGE_SENT, userChatIndex);
            await emitPairAndWait(tavern_events.USER_MESSAGE_RENDERED, eventTypes.USER_MESSAGE_RENDERED, userChatIndex);
            await emitPairAndWait(tavern_events.GENERATION_STARTED, eventTypes.GENERATION_STARTED, genType, options, false);
            await emitPairAndWait(tavern_events.GENERATION_AFTER_COMMANDS, eventTypes.GENERATION_AFTER_COMMANDS, genType, options, false);
            const prompts = await resolveActiveInjectedPrompts();
            if (parentContext()?.eventSource || LISTENERS.has(tavern_events.CHAT_COMPLETION_PROMPT_READY) || LISTENERS.has(tavern_events.CHAT_COMPLETION_SETTINGS_READY)) {
              const source = parentContext()?.chat ?? CHAT;
              const chat = source.map(m => ({ role: m.is_user ? 'user' : m.is_system ? 'system' : 'assistant', content: m.mes ?? m.message ?? '' }));
              if (!chat.length || chat.at(-1).role !== 'user' || chat.at(-1).content !== userText) chat.push({ role: 'user', content: userText });
              const originals = new Map(chat.map(message => [message, { ...message }]));
              const priorMessages = Array.from(originals.values());
              const payload = { chat, dryRun: false };
              await emitPairAndWait(tavern_events.CHAT_COMPLETION_PROMPT_READY, eventTypes.CHAT_COMPLETION_PROMPT_READY, payload);
              const request = { type: genType, messages: payload.chat };
              await emitPairAndWait(tavern_events.CHAT_COMPLETION_SETTINGS_READY, eventTypes.CHAT_COMPLETION_SETTINGS_READY, request);
              if (!controller?.signal.aborted) {
                for (const [index, message] of request.messages.entries()) {
                  const text = typeof message.content === 'string' ? message.content : (Array.isArray(message.content)
                    ? message.content.filter(part => part.type === 'text').map(part => part.text).join('\\n') : '');
                  // Another listener may insert a message ahead of this one, or copy the request.
                  const original = originals.get(message) ?? priorMessages.filter(row => row.role === message.role && row.content && text.startsWith(row.content))
                    .sort((a, b) => b.content.length - a.content.length)[0];
                  const addition = !original ? text : text.startsWith(original.content) ? text.slice(original.content.length) : '';
                  if (addition.trim()) {
                    prompts.push({ id: 'request-' + index, content: addition.trim(), role: message.role, position: 'in_chat', depth: 0 });
                  }
                }
              }
            }
            window.parent.postMessage({ widgetId: WID, type: 'tavern:prepareGenerationResult', requestId: reqId, prompts }, '*');
          } catch (e) {
            reportScriptError('prepareGeneration', e);
            window.parent.postMessage({ widgetId: WID, type: 'tavern:prepareGenerationResult', requestId: reqId, prompts: [] }, '*');
          } finally {
            if (activeGenAbort === controller) activeGenAbort = null;
          }
        })();
      }
      return;
    }
    if (msg.type === 'tavern:worldbookResponse' && typeof msg.requestId === 'string') {
      const pending = PENDING_WB_REQS.get(msg.requestId);
      if (pending) {
        PENDING_WB_REQS.delete(msg.requestId);
        pending.resolve(Array.isArray(msg.entries) ? msg.entries : [], Boolean(msg.found));
      }
      return;
    }
    if (msg.type === 'tavern:mutateMessagesResult' && typeof msg.requestId === 'string') {
      const pending = PENDING_MSG_REQS.get(msg.requestId);
      if (pending) pending.resolve(Array.isArray(msg.results) ? msg.results : []);
      return;
    }
    if (msg.type === 'tavern:worldbookSync') {
      if (Array.isArray(msg.worldbookNames)) {
        WORLDBOOK_NAMES = msg.worldbookNames.slice();
      }
      if (Array.isArray(msg.worldbooks)) {
        WORLDBOOKS = cloneDeep(msg.worldbooks);
        for (let i = 0; i < WORLDBOOKS.length; i++) {
          const b = WORLDBOOKS[i];
          if (b && b.name) WORLDBOOK_CACHE.set(b.name, cloneDeep(b.entries || []));
        }
      } else if (typeof msg.bookName === 'string' && Array.isArray(msg.entries)) {
        WORLDBOOK_CACHE.set(msg.bookName, cloneDeep(msg.entries));
      }
      return;
    }
    if (msg.type === 'tavern:chatChanged') {
      localExtras.clear();
      SCOPED_VARS.chat = {};
      chatId = msg.chatId || 'default';
      emitLocal(tavern_events.CHAT_CHANGED, [chatId]);
      return;
    }
    if (msg.type === 'tavern:scopedVarsSync') {
      if (typeof msg.rev === 'number') {
        if (msg.rev <= LAST_SCOPED_REV) return;
        LAST_SCOPED_REV = msg.rev;
      }
      const isSelfOrigin = typeof msg.originWidgetId === 'string' && msg.originWidgetId === WID;
      if (msg.scopedVariables && typeof msg.scopedVariables === 'object') {
        if (msg.scopedVariables.global && typeof msg.scopedVariables.global === 'object') SCOPED_VARS.global = cloneDeep(msg.scopedVariables.global);
        if (msg.scopedVariables.preset && typeof msg.scopedVariables.preset === 'object') SCOPED_VARS.preset = cloneDeep(msg.scopedVariables.preset);
        if (msg.scopedVariables.character && typeof msg.scopedVariables.character === 'object') SCOPED_VARS.character = cloneDeep(msg.scopedVariables.character);
        if (msg.scopedVariables.chat && typeof msg.scopedVariables.chat === 'object') SCOPED_VARS.chat = cloneDeep(msg.scopedVariables.chat);
        if (msg.scopedVariables.script && typeof msg.scopedVariables.script === 'object') {
          SCOPED_VARS.script = Object.assign(Object.create(null), cloneDeep(msg.scopedVariables.script));
        }
        if (!isSelfOrigin) eventEmit('VARIABLES_UPDATED', STAT);
      } else if (typeof msg.scope === 'string' && msg.data && typeof msg.data === 'object') {
        if (msg.scope === 'script') {
          const key = String(msg.scriptId || '__default__');
          SCOPED_VARS.script[key] = cloneDeep(msg.data);
        } else if (msg.scope === 'chat' || msg.scope === 'global' || msg.scope === 'character' || msg.scope === 'preset') {
          SCOPED_VARS[msg.scope] = cloneDeep(msg.data);
        }
        if (!isSelfOrigin) eventEmit('VARIABLES_UPDATED', STAT);
      }
      return;
    }
    if (msg.type === 'tavern:statSync' && msg.statData && typeof msg.statData === 'object') {
      if (typeof msg.chatSlot === 'string') chatId = msg.chatSlot;
      if (typeof msg.activeGreetingIndex === 'number') writeGreetingIndex = msg.activeGreetingIndex;
      // P1-1: Sync latest turn into mutable CHAT & LAST_MESSAGE_ID before firing turn events
      const hadPendingUser = CHAT.some(function(m){ return Boolean(m && m.__pendingUser); });
      if (hadPendingUser && (msg.turnCountChanged || msg.latestTurn)) {
        for (let i = CHAT.length - 1; i >= 0; i--){
          if (CHAT[i] && CHAT[i].__pendingUser) CHAT.splice(i, 1);
        }
        LAST_MESSAGE_ID = CHAT.length > 0 ? (Number(CHAT[CHAT.length - 1].message_id) || 0) : 0;
      }
      const prevLastId = LAST_MESSAGE_ID;
      let rolledBack = false;
      if (msg.latestTurn && typeof msg.latestTurn === 'object' && typeof msg.latestTurn.index === 'number') {
        const lt = msg.latestTurn;
        const sameTurn = writeTurnId && writeTurnId === lt.turnId;
        writeTurnId = lt.turnId ?? null;
        const turnObj = {
          message_id: lt.index,
          name: lt.userOnly ? (lt.userName || USER) : CHAR,
          role: lt.userOnly ? 'user' : 'assistant',
          is_user: Boolean(lt.userOnly),
          is_system: false,
          is_hidden: false,
          mes: (lt.userOnly ? lt.userMessage : lt.narrative) || '',
          message: (lt.userOnly ? lt.userMessage : lt.narrative) || '',
          data: { stat_data: cloneDeep(msg.statData) },
          extra: {},
        };
        const existingIdx = CHAT.findIndex(function(m){ return m.message_id === lt.index; });
        if (existingIdx >= 0 && sameTurn && localExtras.has(CHAT[existingIdx])) {
          localExtras.set(turnObj, localExtras.get(CHAT[existingIdx]));
          localExtras.delete(CHAT[existingIdx]);
        }
        if (existingIdx >= 0) CHAT[existingIdx] = turnObj;
        else {
          CHAT.push(turnObj);
          CHAT.sort(function(a, b){ return a.message_id - b.message_id; });
        }
        if (lt.index > LAST_MESSAGE_ID) LAST_MESSAGE_ID = lt.index;
        else if (lt.index < LAST_MESSAGE_ID) {
          for (let i = CHAT.length - 1; i >= 0; i--){
            if (CHAT[i].message_id > lt.index) CHAT.splice(i, 1);
          }
          LAST_MESSAGE_ID = lt.index;
          rolledBack = true;
        }
      } else if (typeof msg.lastMessageId === 'number') {
        if (msg.lastMessageId === 0) writeTurnId = null;
        if (msg.lastMessageId > LAST_MESSAGE_ID) {
          LAST_MESSAGE_ID = msg.lastMessageId;
        } else if (msg.lastMessageId < LAST_MESSAGE_ID) {
          for (let i = CHAT.length - 1; i >= 0; i--){
            if (CHAT[i].message_id > msg.lastMessageId) CHAT.splice(i, 1);
          }
          LAST_MESSAGE_ID = msg.lastMessageId;
          rolledBack = true;
        }
      }
      const publicLastId = getLastMessageId();
      if (rolledBack) {
        emitLocal(tavern_events.MESSAGE_DELETED, [publicLastId]);
      }

      const incomingLastId = typeof msg.lastMessageId === 'number' ? msg.lastMessageId : LAST_MESSAGE_ID;
      const isNewTurn = Boolean(msg.turnCountChanged) && incomingLastId > prevLastId && !msg.latestTurn?.userOnly;

      // P1-2: Skip duplicate variable events when incoming statData matches current state or local echo
      const curStatJson = canonicalJson(STAT);
      const incomingStatJson = canonicalJson(msg.statData);
      pendingHostWrite = null;
      const isLocalEcho = incomingStatJson === LAST_PUSHED_STAT_JSON;
      if (isLocalEcho) LAST_PUSHED_STAT_JSON = '';
      const statChanged = incomingStatJson !== curStatJson && !isLocalEcho;

      // The server parsed these commands before it stripped the update block from the narrative.
      const commands = isNewTurn ? msg.latestTurn?.mvuCommands : undefined;
      if (statChanged || commands?.length || isNewTurn) {
        const prevSnap = makeMvuSnapshot(STAT);
        STAT = cloneDeep(msg.statData);
        syncFloorVariables();
        const incomingSnap = makeMvuSnapshot(STAT);
        const initializing = !mvuInitEmitted && Object.keys(STAT).length > 0;
        if (initializing) {
          mvuInitEmitted = true;
          runRegisteredSchemas(STAT, true);
          emitMvuEvent(MVU_EVENTS.VARIABLE_INITIALIZED, makeMvuSnapshot(STAT), CURRENT_ID);
        }
        if (!initializing || isNewTurn) {
          emitMvuEvent(MVU_EVENTS.VARIABLE_UPDATE_STARTED, prevSnap, incomingSnap);
          if (commands?.length) emitMvuEvent(MVU_EVENTS.COMMAND_PARSED, prevSnap, commands, msg.latestTurn.narrative);
          emitMvuEvent(MVU_EVENTS.BEFORE_MESSAGE_UPDATE, { variables: incomingSnap, message_id: publicLastId, message_content: msg.latestTurn?.narrative || '' });
          if (!initializing) runRegisteredSchemas(STAT, true);
          const finalSnap = makeMvuSnapshot(STAT);
          const beforeHandlers = canonicalJson(STAT);
          emitMvuEvent(MVU_EVENTS.VARIABLE_UPDATE_ENDED, finalSnap, prevSnap);
          if (${Boolean(opts.helperRuntime)} && isNewTurn && beforeHandlers === canonicalJson(STAT) &&
              beforeHandlers !== canonicalJson(finalSnap.stat_data)) {
            pushStatUpdate(finalSnap.stat_data, prevSnap, { type: 'message' }, false);
          }
        }
        if (statChanged) emitLocal('VARIABLES_UPDATED', [STAT]);
      }

      if (isNewTurn) {
        emitLocal(tavern_events.MESSAGE_RECEIVED, [publicLastId, 'normal']);
        emitLocal(tavern_events.GENERATION_ENDED, [publicLastId]);
        emitLocal(tavern_events.CHARACTER_MESSAGE_RENDERED, [publicLastId, 'normal']);
      }
      if (statChanged || isNewTurn) postH();
    }
  });

  let lastSentH = -1;
  function measureContentHeight(){
    const body = document.body;
    if (!body) return 0;
    const cs = window.getComputedStyle(body);
    const padBottom = parseFloat(cs.paddingBottom) || 0;
    const scrollY = window.scrollY || window.pageYOffset || 0;
    const vh = window.innerHeight || 0;
    let maxBottom = 0;
    let hasViewportElement = false;
    for (let i = 0; i < body.children.length; i++){
      const el = body.children[i];
      const tag = el.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'LINK') continue;
      const ecs = window.getComputedStyle(el);
      // Skip fixed overlays so they never cause viewport-height growth feedback loops
      if (ecs.position === 'fixed') {
        hasViewportElement = true;
        continue;
      }
      const rect = el.getBoundingClientRect();
      if (rect.height > 0 || rect.width > 0) {
        // Avoid feedback loop when an element stretches to 100vh of the iframe viewport
        if (vh > 0 && Math.abs(rect.height - vh) <= 2 && /100vh|100dvh/i.test(el.getAttribute('style') || '')) {
          hasViewportElement = true;
          continue;
        }
        const mb = parseFloat(ecs.marginBottom) || 0;
        maxBottom = Math.max(maxBottom, rect.bottom + scrollY + mb);
      }
    }
    if (maxBottom > 0) return Math.ceil(maxBottom + padBottom);
    const fallback = Math.ceil(body.offsetHeight || 0);
    // Full-viewport (position: fixed or 100vh) frontends have no flow height; return a
    // constant non-viewport-dependent height so they remain visible without causing feedback loops.
    if (hasViewportElement && fallback < 120) return 520;
    return fallback;
  }
  function postH(){
    try {
      const h = measureContentHeight();
      if (h > 0 && h !== lastSentH) {
        lastSentH = h;
        window.parent.postMessage({ widgetId: WID, type: 'tavern:resize', height: h }, '*');
      }
    } catch(e){}
  }
  let measurementPending = false;
  function schedulePostH(){
    if (measurementPending) return;
    measurementPending = true;
    const measure = () => { measurementPending = false; postH(); };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(measure);
    else setTimeout(measure, 0);
  }
  window.addEventListener('load', function(){
    if (!${Boolean(opts.helperRuntime)}) {
      emitLocal(iframe_events.MESSAGE_IFRAME_RENDER_ENDED, [WID]);
      relayEventToHost(iframe_events.MESSAGE_IFRAME_RENDER_ENDED, [WID]);
    }
    schedulePostH();
  });
  window.addEventListener('resize', schedulePostH);
  document.addEventListener('load', schedulePostH, true);
  document.addEventListener('click', schedulePostH, true);
  document.addEventListener('transitionend', schedulePostH, true);
  document.addEventListener('animationend', schedulePostH, true);
  window.addEventListener('DOMContentLoaded', function(){
    if (!${Boolean(opts.helperRuntime)}) {
      emitLocal(iframe_events.MESSAGE_IFRAME_RENDER_STARTED, [WID]);
      relayEventToHost(iframe_events.MESSAGE_IFRAME_RENDER_STARTED, [WID]);
    }
    if (document.body) {
      const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(schedulePostH) : null;
      let observing = false;
      function updateSizeObserver(){
        if (!ro) return;
        // Nested card frames can set their own height inside a ResizeObserver. Observing
        // their ancestors in the same delivery makes Chromium defer those notifications.
        // Their height/style mutations already reach our outer MutationObserver.
        const enabled = !document.body.querySelector('iframe');
        if (enabled === observing) return;
        observing = enabled;
        if (!enabled) { ro.disconnect(); return; }
        ro.observe(document.body);
        for (let i = 0; i < document.body.children.length; i++){
          const el = document.body.children[i];
          if (el.tagName !== 'SCRIPT' && el.tagName !== 'STYLE') ro.observe(el);
        }
      }
      updateSizeObserver();
      if (typeof MutationObserver !== 'undefined') {
        new MutationObserver(records => {
          if (records.some(record => record.type === 'childList')) updateSizeObserver();
          schedulePostH();
        }).observe(document.body, {
          childList: true,
          subtree: true,
          characterData: true,
          attributes: true,
          attributeFilter: ['class', 'style', 'height', 'width', 'open', 'hidden', 'aria-expanded'],
        });
      }
      document.fonts?.addEventListener('loadingdone', schedulePostH);
    }
    schedulePostH();
  });
})();
</script>` + vueTag;
  const baseStyle = `<meta name="referrer" content="no-referrer" /><style>
html,body{margin:0;padding:4px;height:auto!important;min-height:0!important;background:transparent;color:#e5d9c3;font-family:"Noto Serif SC","Source Han Serif SC",system-ui,sans-serif;box-sizing:border-box;}
*,*::before,*::after{box-sizing:inherit;}
</style>`;
  const prolog = /\s+|<!--[\s\S]*?-->|<!doctype\b[^>]*>|<(html|head)(?=[\s>])(?:[^>"']|"[^"]*"|'[^']*')*>/iy;
  let htmlEnd = 0;
  for (let token = prolog.exec(rawHtml); token; token = prolog.exec(rawHtml)) {
    const tag = token[1]?.toLowerCase();
    if (tag === "head") {
      return rawHtml.slice(0, prolog.lastIndex) + baseStyle + bridgeScript + rawHtml.slice(prolog.lastIndex);
    }
    if (tag === "html") htmlEnd = prolog.lastIndex;
  }
  const head = `<head><meta charset="utf-8" />${baseStyle}${bridgeScript}</head>`;
  if (htmlEnd) return rawHtml.slice(0, htmlEnd) + head + rawHtml.slice(htmlEnd);
  return `<!doctype html><html>${head}<body>${rawHtml}</body></html>`;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  buildHelperScriptsStageHtml,
  buildProseBeautifierSrcDoc,
  buildSandboxedSrcDoc,
  ensureHostJQuery,
  installPanelBridge,
  isProseBeautifierScript,
  normalizeSandboxMessageOps,
  parseSlashCommandAction,
  parseSlashCommandToMessage,
  proseTextToStMesHtml,
  reloadSandboxDefaults,
  replyToHelperControl,
  safeJsonForInlineScript,
  sanitizeHelperScriptForInlineStage
});
/*! Bundled license information:

jquery/dist/jquery.min.js:
  (*! jQuery v3.7.1 | (c) OpenJS Foundation and other contributors | jquery.org/license *)

js-yaml/dist/js-yaml.mjs:
  (*! js-yaml 5.5.0 https://github.com/nodeca/js-yaml @license MIT *)
*/
