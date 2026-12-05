#!/usr/bin/env node

const [resource, action] = process.argv.slice(2);
switch (`${resource} ${action}`) {
  case "source list":
    console.log("old-fixture-source");
    break;
  case "source delete":
  case "source add":
    break;
  case "notebook query":
    console.log(
      JSON.stringify({
        answer: "## Calendar\n\nCity Desk publishes a Friday calendar.",
      }),
    );
    break;
  case "studio status":
    console.log("[]");
    break;
  case "audio create":
  case "video create":
    // Optional media providers are absent in this fixture.
    process.exitCode = 1;
    break;
  default:
    throw new Error("Unexpected fixture notebook command.");
}
