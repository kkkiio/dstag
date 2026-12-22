///|
/// Node sandbox channel used by Router codemode execution.
pub(all) struct Sandbox(@json_process.Child)

///|
pub impl @codemode.VmChannel for Sandbox with fn send(self, data) {
  self.0.send(data)
}

///|
pub impl @codemode.VmChannel for Sandbox with fn recv(self) {
  self.0.recv()
}

///|
pub impl @codemode.VmChannel for Sandbox with fn close(self) {
  self.0.close()
}
