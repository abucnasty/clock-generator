# Rust engine changelog

This log covers the Rust simulator, its Node and WebAssembly bindings, and the request and response contracts they share.

The current Cargo workspace version is `0.3.0`.

## [Unreleased]

## Selected repository history

- The Node and WebAssembly bindings began using the same typed request decoder. The core serializes run responses
  from borrowed data and compares typed state to detect repeats. [#960](https://github.com/abucnasty/clock-generator/pull/960)
- Node and browser workers began using the Rust simulator for clock generation, build checks and timeline recordings.
  Unsupported runs return a refusal to the caller. [#959](https://github.com/abucnasty/clock-generator/pull/959)
- The batch crate added `runJobBatch` to the Node add-on. It admits requests in the order submitted and returns each
  answer in the corresponding position. [#941](https://github.com/abucnasty/clock-generator/pull/941)
- The Rust simulator joined the repository with a native Node add-on and a WebAssembly binding for browser workers.
  The generator initially offered the simulator behind an opt-in switch. [#940](https://github.com/abucnasty/clock-generator/pull/940)
