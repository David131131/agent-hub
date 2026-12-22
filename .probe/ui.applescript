-- Lists what Notification Center shows. With an argument, performs the first action of that name.
on run argv
	set want to ""
	if (count of argv) > 0 then set want to item 1 of argv
	set out to ""
	tell application "System Events"
		set found_ to (every process whose bundle identifier is "com.apple.notificationcenterui")
		if (count of found_) is 0 then return "no notification centre process"
		tell item 1 of found_
			set out to out & "windows=" & ((count of windows) as text) & linefeed
			repeat with w in windows
				set items_ to entire contents of w
				repeat with e in items_
					set line_ to ""
					set hit to missing value
					try
						set line_ to (role of e as text)
					end try
					try
						set line_ to line_ & "/" & (subrole of e as text)
					end try
					try
						set pos_ to position of e
						set size_ to size of e
						set line_ to line_ & " " & (item 1 of pos_ as text) & "," & (item 2 of pos_ as text) & "+" & (item 1 of size_ as text) & "x" & (item 2 of size_ as text)
					end try
					try
						set line_ to line_ & " desc=" & (description of e as text)
					end try
					try
						set line_ to line_ & " value=" & (value of e as text)
					end try
					try
						repeat with a in actions of e
							set d to (description of a as text)
							set line_ to line_ & " [" & d & "]"
							if want is not "" and d is want and hit is missing value then set hit to contents of a
						end repeat
					end try
					set out to out & line_ & linefeed
					if hit is not missing value then
						perform hit
						return out & "PRESSED " & want & linefeed
					end if
				end repeat
			end repeat
		end tell
	end tell
	return out
end run
