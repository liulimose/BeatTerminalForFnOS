'use strict';

let password = '';

function setPassword(pwd) {
  password = pwd;
}

function check(pwd) {
  return pwd === password;
}

function hasPassword() {
  return password !== '';
}

module.exports = { setPassword, check, hasPassword };
