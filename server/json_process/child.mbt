///|
/// A child process speaking one JSON value per line over standard IO.
pub struct Child {
  priv input : @process.WriteToProcess
  priv output : @process.ReadFromProcess
  priv process : @process.Process
}

///|
/// Start the command in the owning group, closing both pipes on launch failure.
pub async fn[X] spawn(
  group : @async.TaskGroup[X],
  command : String,
  args : Array[String],
) -> Child {
  let (stdin, input) = @process.write_to_process()
  errdefer input.close()
  let (output, stdout) = @process.read_from_process()
  errdefer output.close()
  let process = @process.spawn(
    group,
    command,
    args,
    stdin~,
    stdout~,
    no_wait=true,
  )
  { input, output, process, }
}

///|
/// Send a complete JSON frame, raising on a broken pipe.
pub async fn Child::send(self : Self, data : Json) -> Unit {
  self.input.write(data.stringify() + "\n")
}

///|
/// Read the next JSON frame, failing on EOF or malformed output.
pub async fn Child::recv(self : Self) -> Json {
  guard self.output.read_until("\n") is Some(line) else {
    fail("child process closed its output")
  }
  @json.parse(line)
}

///|
/// Stop the process and release the pipes.
pub fn Child::close(self : Self) -> Unit {
  self.input.close()
  self.output.close()
  self.process.cancel()
}
